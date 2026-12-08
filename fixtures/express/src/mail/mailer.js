const nodemailer = require('nodemailer');
const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: 587 });

async function notifyMerchandising(product) {
  await transporter.sendMail({ to: 'merch@example.com', subject: `New product ${product.name}` });
}
module.exports = { notifyMerchandising };
