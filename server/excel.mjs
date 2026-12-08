import zlib from 'node:zlib';
import { withTransaction } from './db.mjs';
import { createLocalSyncContext, createOperationId } from './sync-identity.mjs';
import { enqueueLocalSyncEventTx } from './sync-outbox-events.mjs';

function u16(b, o) {
  return b[o] | (b[o + 1] << 8);
}

function u32(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function xmlUnescape(s) {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, n) => {
      const code = n[0].toLowerCase() === 'x'
        ? parseInt(n.slice(1), 16)
        : parseInt(n, 10);

      try {
        return Number.isFinite(code) ? String.fromCodePoint(code) : _;
      } catch {
        return _;
      }
    });
}

function unzipEntries(buffer) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let eocd = -1;

  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (u32(b, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }

  if (eocd < 0) {
    throw new Error('ملف Excel غير صالح أو ليس XLSX.');
  }

  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const entries = new Map();

  for (let i = 0; i < count; i++) {
    if (u32(b, p) !== 0x02014b50) {
      throw new Error('تعذر قراءة بنية ملف Excel.');
    }

    const method = u16(b, p + 10);
    const compressedSize = u32(b, p + 20);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    const localOffset = u32(b, p + 42);

    const name = b.toString('utf8', p + 46, p + 46 + nameLen);
    const localNameLen = u16(b, localOffset + 26);
    const localExtraLen = u16(b, localOffset + 28);

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = b.subarray(dataStart, dataStart + compressedSize);

    let content;

    if (method === 0) {
      content = compressed;
    } else if (method === 8) {
      content = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(`طريقة ضغط غير مدعومة في ملف Excel: ${method}`);
    }

    entries.set(name, content.toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function columnIndex(cellRef) {
  const letters = String(cellRef ?? '').match(/[A-Z]+/i)?.[0]?.toUpperCase();

  if (!letters) return -1;

  let n = 0;

  for (const ch of letters) {
    n = n * 26 + ch.charCodeAt(0) - 64;
  }

  return n - 1;
}

function allTagText(xml, tag) {
  const out = [];
  const re = new RegExp(
    `<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`,
    'g'
  );

  let m;

  while ((m = re.exec(xml))) {
    out.push(xmlUnescape(m[1].replace(/<[^>]+>/g, '')));
  }

  return out;
}

function parseXlsx(buffer) {
  const files = unzipEntries(buffer);
  const sheet = files.get('xl/worksheets/sheet1.xml');

  if (!sheet) {
    throw new Error('لم أجد ورقة البيانات الأولى داخل ملف Excel.');
  }

  const sharedXml = files.get('xl/sharedStrings.xml') || '';
  const sharedStrings = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;

  let si;

  while ((si = siRe.exec(sharedXml))) {
    sharedStrings.push(allTagText(si[1], 't').join(''));
  }

  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch;

  while ((rowMatch = rowRe.exec(sheet))) {
    const rowAttrs = rowMatch[1];
    const rowXml = rowMatch[2];

    const rowNum = Number(
      rowAttrs.match(/\br="(\d+)"/)?.[1] || (rows.length + 1)
    );

    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;

    while ((cellMatch = cellRe.exec(rowXml))) {
      const attrs = cellMatch[1];
      const body = cellMatch[2] || '';

      const ref = attrs.match(/\br="([^"]+)"/)?.[1];
      const idx = columnIndex(ref);

      if (idx < 0) continue;

      const type = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
      const v = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1] ?? '';

      let value = '';

      if (type === 's') {
        value = sharedStrings[Number(v)] ?? '';
      } else if (type === 'inlineStr') {
        value = allTagText(body, 't').join('');
      } else if (type === 'b') {
        value = v === '1' ? 'TRUE' : 'FALSE';
      } else {
        value = xmlUnescape(v);
      }

      // الحفاظ على موقع الخلية الأصلي حتى لو كانت الخلايا السابقة فارغة.
      cells[idx] = value;
    }

    rows.push({ rowNumber: rowNum, cells });
  }

  const headerRow = rows.find(
    r => r.cells.some(v => String(v ?? '').trim() !== '')
  );

  if (!headerRow) return [];

  const headers = headerRow.cells.map((v, i) => {
    const h = String(v ?? '').trim();
    return h || `__EMPTY_${i}`;
  });

  return rows
    .filter(
      r =>
        r.rowNumber > headerRow.rowNumber &&
        r.cells.some(v => String(v ?? '').trim() !== '')
    )
    .map(r => {
      const data = {};

      headers.forEach((h, i) => {
        data[h] = r.cells[i] ?? '';
      });

      return { rowNumber: r.rowNumber, data };
    });
}

function normalizedHeader(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه');
}

function pick(row, aliases) {
  const wanted = new Set(aliases.map(normalizedHeader));

  for (const [key, value] of Object.entries(row || {})) {
    if (wanted.has(normalizedHeader(key))) {
      return value;
    }
  }

  return '';
}

function asNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    return 0;
  }

  const normalized = String(value)
    .trim()
    .replace(/٬/g, '')
    .replace(/٫/g, '.')
    .replace(/,/g, '');

  const n = Number(normalized);
  return Number.isFinite(n) ? n : NaN;
}

function normalizeRow(record) {
  const row = record.data || {};

  const barcodeValue = pick(row, [
    'barcode',
    'bar code',
    'باركود',
    'الباركود',
    'رقم الباركود'
  ]);
  const extraBarcodeValue = pick(row, [
    'additional barcodes',
    'extra barcodes',
    'barcodes',
    'الباركودات الإضافية',
    'باركودات إضافية',
    'الباركودات'
  ]);
  const additionalBarcodes = String(extraBarcodeValue ?? '')
    .split(/[;\n،]+/)
    .map(v => v.trim())
    .filter(Boolean);

  return {
    rowNumber: record.rowNumber,

    name: String(
      pick(row, [
        'name',
        'اسم السلعة',
        'السلعة',
        'اسم المنتج',
        'المنتج',
        'product'
      ]) ?? ''
    ).trim(),

    barcode: String(barcodeValue ?? '').trim() || null,
    additionalBarcodes,

    purchase: asNumber(
      pick(row, [
        'purchase',
        'سعر الشراء',
        'ثمن الشراء',
        'purchase_price',
        'cost'
      ])
    ),

    price: asNumber(
      pick(row, [
        'price',
        'سعر البيع',
        'ثمن البيع',
        'sale_price',
        'selling price'
      ])
    ),

    stock: asNumber(
      pick(row, [
        'stock',
        'المخزون',
        'الكمية',
        'quantity',
        'الكمية الحالية'
      ])
    ),

    min: asNumber(
      pick(row, [
        'min',
        'الحد الأدنى',
        'minimum_stock',
        'minimum',
        'اقل كمية'
      ])
    ),

    category: String(
      pick(row, ['category', 'التصنيف', 'الصنف', 'الفئة']) ?? ''
    ).trim(),

    unit: String(
      pick(row, ['unit', 'الوحدة', 'وحدة القياس']) ?? ''
    ).trim()
  };
}

function generateBarcode(existing = new Set()) {
  // Generate a 13-digit EAN-13 value: 12 data digits + valid check digit.
  // Prefix 629 is used as an internal namespace here; it does not imply GS1 registration.
  for (let i = 0; i < 10000; i++) {
    const body = `629${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`;
    let sum = 0;
    for (let j = 0; j < 12; j++) {
      sum += Number(body[j]) * (j % 2 === 0 ? 1 : 3);
    }
    const code = body + String((10 - (sum % 10)) % 10);

    if (!existing.has(code)) {
      existing.add(code);
      return code;
    }
  }

  throw new Error('تعذر إنشاء باركود تلقائي.');
}

function validateRecords(records) {
  const normalized = records.map(normalizeRow);
  const errors = [];
  const existing = new Set();
  const seen = new Map();

  // جمع الباركودات الموجودة في ملف Excel.
  for (const r of normalized) {
    for (const code of [r.barcode, ...(r.additionalBarcodes || [])].filter(Boolean)) {
      existing.add(code);
      if (!seen.has(code)) seen.set(code, r.rowNumber);
    }
  }

  // توليد باركود للخانات الفارغة فقط.
  for (const r of normalized) {
    if (!r.barcode) {
      r.barcode = generateBarcode(existing);
      existing.add(r.barcode);
    }
  }

  // التحقق من البيانات والتكرار.
  const barcodeRows = new Map();

  for (const r of normalized) {
    const rowErrors = [];

    if (!r.name) {
      rowErrors.push('اسم السلعة مطلوب');
    }

    for (const [label, val] of [
      ['سعر الشراء', r.purchase],
      ['سعر البيع', r.price],
      ['المخزون', r.stock],
      ['الحد الأدنى', r.min]
    ]) {
      if (!Number.isFinite(val)) {
        rowErrors.push(`${label} غير صالح`);
      } else if (val < 0) {
        rowErrors.push(`${label} لا يمكن أن يكون سالبًا`);
      }
    }

    const rowCodes = [...new Set([r.barcode, ...r.additionalBarcodes].filter(Boolean))];
    for (const code of rowCodes) {
      const prev = barcodeRows.get(code);
      if (prev) rowErrors.push(`الباركود ${code} مكرر داخل الملف (السطر ${prev})`);
      else barcodeRows.set(code, r.rowNumber);
    }

    if (rowErrors.length) {
      errors.push({
        row: r.rowNumber,
        errors: rowErrors,
        data: r
      });
    }
  }

  return { normalized, errors };
}

export async function previewXlsx(buffer) {
  const records = parseXlsx(buffer);
  const headers = records.length ? Object.keys(records[0].data) : [];

  const { normalized, errors } = validateRecords(records);
  const badRows = new Set(errors.map(e => e.row));

  const preview = normalized.slice(0, 200).map(r => ({
    row: r.rowNumber,
    name: r.name,
    barcode: r.barcode || '',
    additionalBarcodes: r.additionalBarcodes || [],
    category: r.category,
    unit: r.unit,
    purchase: r.purchase,
    price: r.price,
    stock: r.stock,
    min: r.min,
    valid: !badRows.has(r.rowNumber)
  }));

  return {
    headers,
    rows: records.length,
    validRows: records.length - errors.length,
    errorCount: errors.length,
    errors: errors.slice(0, 200),
    preview
  };
}

export async function importXlsx(buffer, userId) {
  const records = parseXlsx(buffer);
  const { normalized, errors } = validateRecords(records);

  if (!normalized.length) {
    return {
      created: 0,
      updated: 0,
      rows: 0,
      skipped: 0,
      errors: []
    };
  }

  const invalid = new Set(errors.map(e => e.row));
  const syncContext = await createLocalSyncContext();
  const emit = (client, event) => enqueueLocalSyncEventTx(client,
    { ...syncContext, operationId: createOperationId() }, event);

  return withTransaction(async c => {
    let created = 0;
    let updated = 0;
    let skipped = 0;

    // منع تصادم الباركودات المولّدة مع المنتجات الموجودة في قاعدة البيانات.
    const dbBarcodes = new Set(
      (
        await c.query(
          `SELECT barcode FROM products WHERE barcode IS NOT NULL UNION SELECT barcode FROM product_barcodes`
        )
      ).rows.map(x => String(x.barcode))
    );

    for (const row of normalized) {
      if (invalid.has(row.rowNumber)) {
        skipped++;
        continue;
      }

      let {
        name,
        barcode,
        purchase,
        price,
        stock,
        min,
        category,
        unit
      } = row;

      if (!barcode || dbBarcodes.has(barcode)) {
        // إذا كان الباركود موجودًا أصلًا في قاعدة البيانات، نتركه
        // للتحديث فقط عندما يكون باركودًا واردًا من Excel.
        if (!row.barcode) {
          barcode = generateBarcode(dbBarcodes);
        }
      }

      let cat = null;
      if (category) {
        const prior = (await c.query('SELECT id FROM categories WHERE name=$1 LIMIT 1', [category])).rows[0];
        const categoryRow = (await c.query(
          `INSERT INTO categories(name,active) VALUES($1,true)
           ON CONFLICT(name) DO UPDATE SET active=true
           RETURNING id,name,active`, [category]
        )).rows[0];
        cat = categoryRow.id;
        await emit(c, {
          entityType: 'category', entityId: categoryRow.id,
          eventType: prior ? 'category.updated' : 'category.created',
          payload: { category: categoryRow }, userId
        });
      }

      let unt = null;
      if (unit) {
        const prior = (await c.query('SELECT id FROM units WHERE name=$1 LIMIT 1', [unit])).rows[0];
        const unitRow = (await c.query(
          `INSERT INTO units(name,symbol,active) VALUES($1,$2,true)
           ON CONFLICT(name) DO UPDATE SET active=true
           RETURNING id,name,symbol,active`, [unit, unit]
        )).rows[0];
        unt = unitRow.id;
        await emit(c, {
          entityType: 'unit', entityId: unitRow.id,
          eventType: prior ? 'unit.updated' : 'unit.created',
          payload: { unit: unitRow }, userId
        });
      }

      let result;
      let oldStock = null;

      const rowCodes = [...new Set([barcode, ...(row.additionalBarcodes || [])].filter(Boolean))];
      if (rowCodes.length) {
        const old = await c.query(
          `SELECT p.id,p.current_stock,p.barcode
           FROM products p
           WHERE p.barcode = ANY($1::text[])
              OR EXISTS (SELECT 1 FROM product_barcodes pb WHERE pb.product_id=p.id AND pb.barcode=ANY($1::text[]))
           ORDER BY CASE WHEN p.barcode = ANY($1::text[]) THEN 0 ELSE 1 END
           LIMIT 1 FOR UPDATE`,
          [rowCodes]
        );
        if (old.rows[0]) {
          oldStock = Number(old.rows[0].current_stock);
          result = await c.query(
            `UPDATE products
             SET barcode=COALESCE(NULLIF(barcode,''),$8),
                 name=$1,category_id=$2,unit_id=$3,purchase_price=$4,sale_price=$5,
                 current_stock=$6,minimum_stock=$7,
                 active=true,
                 updated_at=now()
             WHERE id=$9 RETURNING id,current_stock,barcode,active,category_id,unit_id,name,purchase_price,sale_price,minimum_stock,created_at,updated_at`,
            [name,cat,unt,purchase,price,stock,min,barcode,old.rows[0].id]
          );
          barcode = result.rows[0].barcode;
        }
      }

      if (!result?.rowCount) {
        result = await c.query(
          `INSERT INTO products(
             barcode,
             name,
             category_id,
             unit_id,
             purchase_price,
             sale_price,
             current_stock,
             minimum_stock,
             active
           )
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,true)
           RETURNING id,current_stock,barcode,active,category_id,unit_id,name,purchase_price,sale_price,minimum_stock,created_at,updated_at`,
          [
            barcode,
            name,
            cat,
            unt,
            purchase,
            price,
            stock,
            min
          ]
        );

        created++;
        dbBarcodes.add(String(barcode));
      } else {
        updated++;
      }

      // استيراد الباركودات الإضافية بشكل تراكمي وآمن (لا يحذف باركودات موجودة).
      const productId = result.rows[0].id;
      for (const code of (row.additionalBarcodes || [])) {
        if (!code || code === barcode) continue;
        const owner = await c.query(
          `SELECT id FROM products WHERE barcode=$1 UNION ALL SELECT product_id AS id FROM product_barcodes WHERE barcode=$1 LIMIT 1`,
          [code]
        );
        if (owner.rows[0] && String(owner.rows[0].id) !== String(productId)) {
          throw new Error(`الباركود ${code} مرتبط بسلعة أخرى. تم إلغاء الاستيراد بالكامل.`);
        }
        await c.query(`INSERT INTO product_barcodes(product_id,barcode) VALUES($1,$2) ON CONFLICT(barcode) DO NOTHING`, [productId, code]);
      }

      let movement = null;
      if (oldStock !== null) {
        const diff = stock - oldStock;
        if (diff) {
          movement = (await c.query(
            `INSERT INTO stock_movements(
               product_id,type,quantity,note,user_id
             ) VALUES($1,$2,$3,'استيراد Excel',$4) RETURNING *`,
            [productId,diff > 0 ? 'IMPORT_IN' : 'IMPORT_OUT',diff,userId]
          )).rows[0];
        }
      } else if (stock !== 0) {
        movement = (await c.query(
          `INSERT INTO stock_movements(product_id,type,quantity,note,user_id)
           VALUES($1,'OPENING',$2,'رصيد افتتاحي من Excel',$3) RETURNING *`,
          [productId,stock,userId]
        )).rows[0];
      }

      const productRow = (await c.query(
        `SELECT p.*,c.name AS category,u.name AS unit
         FROM products p
         LEFT JOIN categories c ON c.id=p.category_id
         LEFT JOIN units u ON u.id=p.unit_id
         WHERE p.id=$1`, [productId]
      )).rows[0];
      const aliases = (await c.query(
        'SELECT barcode FROM product_barcodes WHERE product_id=$1 ORDER BY barcode', [productId]
      )).rows.map(x => x.barcode);
      await emit(c, {
        entityType: 'product', entityId: productId,
        eventType: oldStock === null ? 'product.created' : 'product.updated',
        payload: { product: { ...productRow, current_stock: oldStock === null && movement ? 0 : productRow.current_stock }, barcodes: [productRow.barcode,...aliases].filter(Boolean) },
        userId
      });
      if (movement) {
        await emit(c, {
          entityType: 'inventory_adjustment', entityId: movement.id,
          eventType: 'stock.adjusted',
          payload: { productId, quantity: Number(movement.quantity), movement },
          userId
        });
      }
    }

    return {
      created,
      updated,
      rows: normalized.length,
      skipped,
      errors
    };
  });
}
