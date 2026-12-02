const axios = require('axios');

// ==========================================
// 🔒 REPLACE THESE WITH YOUR ACTUAL CREDENTIALS
// ==========================================
const WHATSAPP_PHONE_NUMBER_ID = '1504217266100534'; // e.g., 1504217266100534
const WHATSAPP_ACCESS_TOKEN = 'EAAfqWZCURmhcBTPg7A5PyTTZB2BrrS7y1lApvO5GsvSZCxkXvg0o2ctyX4QIxHhXybdTGCZBrFgrby25mMSFBweqiedqAa3nu16oPKKE7uQlLlKUgzPJYm8dffr64czNJVhbamNIedFZCg0IqYLge7K1ZAuC52VZCBViOFMycMa9rlhZCfORcZA6Pe0nPADCOE7JZAVLN8XrzmnswezifHiAht9L8RgFKvfImWSH5GrizIAaHFbYYPjJKiAJYpc62WH8Ab8oerB4YDDNmphZAc2hf0ZD'; // The long string starting with EAAG...
const TEMPLATE_NAME = 'payment_receipt';
const TEMPLATE_LANGUAGE = 'en_US'; // Use 'en_US' or 'en' depending on what you selected

/**
 * Sends a WhatsApp payment receipt message using Meta's Cloud API.
 * 
 * @param {string} recipientPhone The recipient's phone number (e.g., '254721249825')
 * @param {string} customerName The name of the customer
 * @param {string} amount The payment amount
 * @param {string} bookingRef The booking reference number
 * @param {string} mpesaRef The M-Pesa transaction reference
 * @param {string} receiptNo The M-Pesa receipt number
 */
async function sendPaymentReceipt(recipientPhone, customerName, amount, bookingRef, mpesaRef, receiptNo) {
    try {
        // Ensure the phone number is formatted correctly (Meta requires country code without '+' or spaces)
        // If your number comes in with a '+', strip it.
        const formattedPhone = recipientPhone.replace(/\D/g, ''); 

        const url = `https://graph.facebook.com/v20.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`;

        const payload = {
            messaging_product: "whatsapp",
            to: formattedPhone,
            type: "template",
            template: {
                name: TEMPLATE_NAME,
                language: {
                    code: TEMPLATE_LANGUAGE
                },
                components: [
                    {
                        type: "body",
                        parameters: [
                            { type: "text", text: customerName },  // {{1}}
                            { type: "text", text: amount },        // {{2}}
                            { type: "text", text: bookingRef },    // {{3}}
                            { type: "text", text: mpesaRef },      // {{4}}
                            { type: "text", text: receiptNo }      // {{5}}
                        ]
                    }
                ]
            }
        };

        const response = await axios.post(url, payload, {
            headers: {
                'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            }
        });

        console.log(`✅ WhatsApp receipt sent successfully to ${formattedPhone}. Message ID: ${response.data.messages[0].id}`);
        return response.data;

    } catch (error) {
        // Log the detailed error from Meta if it fails
        const errorData = error.response ? error.response.data : error.message;
        console.error(`❌ Failed to send WhatsApp message to ${recipientPhone}:`, JSON.stringify(errorData, null, 2));
        throw error;
    }
}

module.exports = {
    sendPaymentReceipt
};