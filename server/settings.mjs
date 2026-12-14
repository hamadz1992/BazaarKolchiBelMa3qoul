import {query} from './db.mjs';

const clamp=(value,min,max,def)=>{
  const n=Number(value);
  return Number.isFinite(n)?Math.min(Math.max(n,min),max):def;
};

export async function getSettings(client=null){
  const db=client||{query};
  const s=(await db.query(`SELECT * FROM store_settings WHERE id=1`)).rows[0]||{};
  const p=(await db.query(`SELECT settings FROM print_settings WHERE id=1`)).rows[0]?.settings||{};
  return {
    store:s,
    print:p,
    zakat:{
      nisab:Number(s.zakat_nisab ?? 1800000),
      rate:Number(s.zakat_rate ?? 2.5),
      hawlDays:Number(s.zakat_hawl_days ?? 354),
      startDate:s.zakat_start_date ? String(s.zakat_start_date).slice(0,10) : ''
    },
    stagnant:{
      days:Number(s.stagnant_days ?? 30),
      minProfitPercent:Number(s.stagnant_min_profit_percent ?? 5),
      discountFirst:Number(s.stagnant_discount_first ?? 10),
      discountSecond:Number(s.stagnant_discount_second ?? 15),
      discountThird:Number(s.stagnant_discount_third ?? 20)
    }
  };
}

export async function saveStoreSettings(d={}){
  const stagnant=d.stagnant&&typeof d.stagnant==='object'?d.stagnant:{};
  const days=Math.round(clamp(stagnant.days,30,3650,30));
  const minProfitPercent=clamp(stagnant.minProfitPercent,0,100,5);
  const discountFirst=clamp(stagnant.discountFirst,0,100,10);
  const discountSecond=clamp(stagnant.discountSecond,0,100,15);
  const discountThird=clamp(stagnant.discountThird,0,100,20);

  await query(`
    INSERT INTO store_settings(
      id,store_name,phone,address,currency,opening_hours,is_open,
      stagnant_days,stagnant_min_profit_percent,stagnant_discount_first,
      stagnant_discount_second,stagnant_discount_third,invoice_footer,updated_at
    ) VALUES(1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
    ON CONFLICT(id) DO UPDATE SET
      store_name=EXCLUDED.store_name,
      phone=EXCLUDED.phone,
      address=EXCLUDED.address,
      currency=EXCLUDED.currency,
      opening_hours=EXCLUDED.opening_hours,
      is_open=EXCLUDED.is_open,
      stagnant_days=EXCLUDED.stagnant_days,
      stagnant_min_profit_percent=EXCLUDED.stagnant_min_profit_percent,
      stagnant_discount_first=EXCLUDED.stagnant_discount_first,
      stagnant_discount_second=EXCLUDED.stagnant_discount_second,
      stagnant_discount_third=EXCLUDED.stagnant_discount_third,
      invoice_footer=COALESCE(EXCLUDED.invoice_footer,store_settings.invoice_footer),
      updated_at=now()
    RETURNING *`,[
      d.shopName??d.storeName??null,
      d.phone??null,
      d.address??null,
      d.currency??'DZD',
      d.openingHours??d.hours??null,
      d.isOpen!==false,
      days,minProfitPercent,discountFirst,discountSecond,discountThird,
      d.invoiceFooter??null
    ]);

  if(d.printSettings&&typeof d.printSettings==='object'){
    await query(`
      INSERT INTO print_settings(id,settings,updated_at)
      VALUES(1,$1::jsonb,now())
      ON CONFLICT(id) DO UPDATE SET
        settings=EXCLUDED.settings,
        updated_at=EXCLUDED.updated_at`,
      [JSON.stringify(d.printSettings)]
    );
  }

  // القراءة بعد الكتابة هي المرجع الوحيد الذي تعتمد عليه الواجهة.
  return getSettings();
}


export async function saveZakatSettings(d={}){
  const nisab=Number(d.nisab);
  const rate=Number(d.rate);
  const hawlDays=Number(d.hawlDays);
  const startDate=typeof d.startDate==='string' ? d.startDate.trim() : '';

  if(!Number.isFinite(nisab)||nisab<=0||nisab>100000000000){
    throw Object.assign(new Error('قيمة النصاب يجب أن تكون أكبر من صفر.'),{statusCode:400});
  }
  if(!Number.isFinite(rate)||rate<=0||rate>10){
    throw Object.assign(new Error('نسبة الزكاة يجب أن تكون أكبر من صفر ولا تتجاوز 10%.') ,{statusCode:400});
  }
  if(!Number.isInteger(hawlDays)||hawlDays<300||hawlDays>400){
    throw Object.assign(new Error('مدة الحول يجب أن تكون بين 300 و400 يومًا.'),{statusCode:400});
  }
  if(startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)){
    throw Object.assign(new Error('تاريخ بداية الحول غير صالح.'),{statusCode:400});
  }
  if(startDate){
    const parsed=new Date(`${startDate}T00:00:00Z`);
    if(Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==startDate){
      throw Object.assign(new Error('تاريخ بداية الحول غير صالح.'),{statusCode:400});
    }
  }

  const result=await query(`
    INSERT INTO store_settings(id,zakat_nisab,zakat_rate,zakat_hawl_days,zakat_start_date,updated_at)
    VALUES(1,$1,$2,$3,$4,now())
    ON CONFLICT(id) DO UPDATE SET
      zakat_nisab=EXCLUDED.zakat_nisab,
      zakat_rate=EXCLUDED.zakat_rate,
      zakat_hawl_days=EXCLUDED.zakat_hawl_days,
      zakat_start_date=EXCLUDED.zakat_start_date,
      updated_at=now()
    RETURNING zakat_nisab,zakat_rate,zakat_hawl_days,zakat_start_date`,[nisab,rate,hawlDays,startDate||null]);
  const row=result.rows[0]||{};
  return {nisab:Number(row.zakat_nisab??nisab),rate:Number(row.zakat_rate??rate),hawlDays:Number(row.zakat_hawl_days??hawlDays),startDate:row.zakat_start_date?String(row.zakat_start_date).slice(0,10):''};
}
