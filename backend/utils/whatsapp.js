const path = require('path');
const axios = require('axios');

// Load backend/.env (this file lives in backend/utils)
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const GRAPH_VERSION = 'v21.0';

function cfg() {
    return {
        phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
        accessToken: (process.env.WHATSAPP_ACCESS_TOKEN || '').trim(),
        templateName: (process.env.WHATSAPP_TEMPLATE_NAME || 'payment_receipt').trim(),
        templateLanguage: (process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en').trim(),
    };
}

/** True when the credentials needed to send are present in .env */
function whatsappConfigured() {
    const { phoneNumberId, accessToken } = cfg();
    return Boolean(phoneNumberId && accessToken);
}

/**
 * Sends a WhatsApp payment receipt using an approved template.
 * Template body placeholders: {{1}} name, {{2}} amount, {{3}} booking ref,
 * {{4}} M-Pesa ref, {{5}} receipt number.
 */
async function sendPaymentReceipt(recipientPhone, customerName, amount, bookingRef, mpesaRef, receiptNo) {
    const { phoneNumberId, accessToken, templateName, templateLanguage } = cfg();

    if (!phoneNumberId || !accessToken) {
        throw new Error('WhatsApp is not configured: set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN in backend/.env');
    }

    // Digits only, international format, e.g. 254721249825
    let to = String(recipientPhone || '').replace(/\D/g, '');
    if (to.startsWith('0')) to = '254' + to.slice(1);
    if (to.length < 11) {
        throw new Error('Invalid WhatsApp number: ' + recipientPhone);
    }

    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;

    const payload = {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
            name: templateName,
            language: { code: templateLanguage },
            components: [
                {
                    type: 'body',
                    parameters: [
                        { type: 'text', text: String(customerName || 'Customer') },
                        { type: 'text', text: String(amount) },
                        { type: 'text', text: String(bookingRef) },
                        { type: 'text', text: String(mpesaRef || 'N/A') },
                        { type: 'text', text: String(receiptNo) },
                    ],
                },
            ],
        },
    };

    try {
        const response = await axios.post(url, payload, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            },
            timeout: 15000,
        });

        const id = response.data?.messages?.[0]?.id;
        console.log(`✅ WhatsApp receipt sent to ${to}. Message ID: ${id}`);
        return response.data;
    } catch (error) {
        const errorData = error.response ? error.response.data : error.message;
        console.error(`❌ Failed to send WhatsApp message to ${to}:`, JSON.stringify(errorData, null, 2));
        throw error;
    }
}

module.exports = {
    sendPaymentReceipt,
    whatsappConfigured,
};