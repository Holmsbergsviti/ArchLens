const productRepository = require('../repositories/productRepository');
async function auditAll() { return productRepository.findAll({}); }
module.exports = { auditAll };
