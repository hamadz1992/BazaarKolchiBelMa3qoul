
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const admin = require('firebase-admin');

let appPromise;

async function firebaseApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const credentialPath = String(
        process.env.FIREBASE_SERVICE_ACCOUNT_PATH || ''
      ).trim();

      if (!credentialPath) {
        console.error('[FCM] FIREBASE_SERVICE_ACCOUNT_PATH is missing');
        return null;
      }

      const fs = await import('node:fs');
      const serviceAccount = JSON.parse(
        fs.readFileSync(credentialPath, 'utf8')
      );

      if (!admin.apps.length) {
        admin.initializeApp({
          credential: admin.credential.cert(serviceAccount)
        });
      }

      return admin.messaging();
    })().catch(error => {
      appPromise = null;
      throw error;
    });
  }

  return appPromise;
}

export async function sendSalePush({
  saleId,
  invoiceNumber,
  total
}) {
  try {
    const messaging = await firebaseApp();

    if (!messaging) {
      return { sent: 0, skipped: true };
    }

    const { query } = await import('./db.mjs');

    const rows = await query(
      'SELECT token FROM mobile_push_tokens WHERE active=true'
    );

    const tokens = [
      ...new Set(rows.rows.map(row => row.token).filter(Boolean))
    ];

    if (!tokens.length) {
      return { sent: 0 };
    }

    const title = 'عملية بيع جديدة';
    const body = `الفاتورة ${invoiceNumber || saleId} — ${Number(total || 0).toFixed(2)}`;

    const result = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: {
        type: 'sale',
        saleId: String(saleId),
        invoiceNumber: String(invoiceNumber || '')
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'bazaar_sales',
          sound: 'default'
        }
      }
    });

    const invalid = [];

    result.responses.forEach((response, index) => {
      if (
        !response.success &&
        [
          'messaging/registration-token-not-registered',
          'messaging/invalid-registration-token'
        ].includes(response.error?.code)
      ) {
        invalid.push(tokens[index]);
      }
    });

    if (invalid.length) {
      await query(
        'UPDATE mobile_push_tokens SET active=false, updated_at=now() WHERE token = ANY($1::text[])',
        [invalid]
      );
    }

    console.log(
      `[FCM] Sent: ${result.successCount}, Failed: ${result.failureCount}`
    );

    return {
      sent: result.successCount,
      failed: result.failureCount
    };
  } catch (error) {
    console.error(
      '[FCM] Sale notification failed:',
      error?.code || '',
      error?.message || error
    );

    return { sent: 0, error: true };
  }
}
