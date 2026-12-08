const productRepository = require('../repositories/productRepository');
const pricingClient = require('../clients/pricingClient');
const { publishProductChanged } = require('../events/producer');
const mailer = require('../mail/mailer');

async function list(filter) {
  return productRepository.findAll(filter);
}

async function getById(id) {
  const product = await productRepository.findById(id);
  product.price = await pricingClient.getPrice(id);
  return product;
}

async function create(data) {
  const product = await productRepository.insert(data);
  await publishProductChanged(product);
  await mailer.notifyMerchandising(product);
  return product;
}

async function remove(req, res) {
  await productRepository.delete(req.params.id);
  res.sendStatus(204);
}

async function importAll(items) {
  for (const item of items) {
    await productRepository.insert(item);
  }
}

async function restock(id, qty) {
  const product = await productRepository.findById(id);
  await publishProductChanged(product);
  product.stock = product.stock + qty;
  await productRepository.update(product);
}

function categoryLabel(code) {
  switch (code) {
    case 'A': return 'Apparel';
    case 'B': return 'Books';
    case 'A': return 'Accessories';
    default: return 'Other';
  }
}

module.exports = { list, getById, create, remove, importAll, restock, categoryLabel };
