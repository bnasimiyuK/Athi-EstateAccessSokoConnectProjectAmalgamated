// test-wa.js
// Usage:
//   node test-wa.js                  -> uses the default test number below
//   node test-wa.js 254721249825     -> uses the number you pass in
//   node test-wa.js --manual 254721249825   -> skips the database, sends sample data

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { sendPaymentReceipt } = require('./utils/whatsapp');
const db = require('./db'); // adjust to your actual database connection file

// ---- Config ----------------------------------------------------------------
const DEFAULT_TEST_NUMBER = '254721249825'; // must be verified under "To" on Meta's API Setup page
const MOCK_MPESA_REF = 'QJ12345678';
const MOCK_RECEIPT_NO = 'SJ12AB34CD';

// ---- Helpers ---------------------------------------------------------------
const args = process.argv.slice(2);
const manualMode = args.includes('--manual');
const numberArg = args.find((a) => !a.startsWith('--'));

// Digits only, e.g. "+254 721-249-825" -> "254721249825"
function normalizePhone(raw) {
    return String(raw || '').replace(/\D/g, '');
}

// Handles mssql ({ recordset }), pg ({ rows }) and mysql2 ([rows, fields])
function extractRows(result) {
    if (!result) return [];
    if (Array.isArray(result.recordset)) return result.recordset;
    if (Array.isArray(result.rows)) return result.rows;
    if (Array.isArray(result)) return Array.isArray(result[0]) ? result[0] : result;
    return [];
}

function checkEnv() {
    const required = [
        'WHATSAPP_PHONE_NUMBER_ID',
        'WHATSAPP_ACCESS_TOKEN',
        'WHATSAPP_TEMPLATE_NAME',
        'WHATSAPP_TEMPLATE_LANGUAGE',
    ];
    const missing = required.filter((k) => !process.env[k]);
    if (missing.length) {
        console.error('❌ Missing .env values:', missing.join(', '));
        return false;
    }
    console.log('✅ .env loaded');
    console.log('   Phone number ID :', process.env.WHATSAPP_PHONE_NUMBER_ID);
    console.log('   Token length    :', process.env.WHATSAPP_ACCESS_TOKEN.trim().length);
    console.log('   Template        :', process.env.WHATSAPP_TEMPLATE_NAME, '/', process.env.WHATSAPP_TEMPLATE_LANGUAGE);
    return true;
}

async function getBooking(phone) {
    // Match on the last 9 digits so 0721..., +254721... and 254721... all work.
    // 'phone' is digits only, so it is safe to place in the query.
    const last9 = phone.slice(-9);

    const result = await db.query(`
        SELECT TOP 1
            u.phone_number AS phone,
            u.first_name   AS name,
            b.id           AS booking_id,
            b.amount       AS amount
        FROM bookings b
        JOIN users u ON b.user_id = u.id
        WHERE RIGHT(REPLACE(REPLACE(u.phone_number, '+', ''), ' ', ''), 9) = '${last9}'
        ORDER BY b.id DESC
    `);

    return extractRows(result)[0] || null;
}

// ---- Main ------------------------------------------------------------------
async function run() {
    if (!checkEnv()) return 1;

    const phone = normalizePhone(numberArg || DEFAULT_TEST_NUMBER);
    if (phone.length < 11) {
        console.error('❌ Use international format, digits only, e.g. 254721249825. Got:', phone);
        return 1;
    }

    let booking;

    if (manualMode) {
        console.log('ℹ️  Manual mode: skipping database.');
        booking = { phone, name: 'Test User', booking_id: 'TEST-001', amount: 1500 };
    } else {
        console.log('🔎 Looking up latest booking for', phone, '...');
        booking = await getBooking(phone);
        if (!booking) {
            console.error('❌ No booking found for that number. Try: node test-wa.js --manual ' + phone);
            return 1;
        }
        console.log('✅ Found booking', booking.booking_id, 'for', booking.name);
    }

    // The WhatsApp API needs the number in digits-only international format.
    const to = normalizePhone(booking.phone);
    // If the DB stores 07XXXXXXXX, convert to 2547XXXXXXXX.
    const toIntl = to.startsWith('0') ? '254' + to.slice(1) : to;

    console.log('📤 Sending receipt to', toIntl, '...');

    const response = await sendPaymentReceipt(
        toIntl,
        booking.name || 'Customer',
        String(booking.amount),
        String(booking.booking_id),
        MOCK_MPESA_REF,
        MOCK_RECEIPT_NO
    );

    if (response) console.log('Response:', JSON.stringify(response, null, 2));
    console.log('✅ Test finished. Check WhatsApp on', toIntl);
    return 0;
}

run()
    .then((code) => process.exit(code))
    .catch((err) => {
        console.error('❌ Test failed:', err.response?.data ? JSON.stringify(err.response.data, null, 2) : err);
        process.exit(1);
    });