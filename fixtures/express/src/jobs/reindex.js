const cron = require('node-cron');
const productRepository = require('../repositories/productRepository');
const { Queue } = require('bullmq');
const searchQueue = new Queue('search-index');

cron.schedule('0 */2 * * *', async () => {
  const products = await productRepository.findAll({});
  await searchQueue.add('reindex', { count: products.length });
});
