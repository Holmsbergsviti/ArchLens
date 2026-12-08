const { Kafka } = require('kafkajs');
const productRepository = require('../repositories/productRepository');
const kafka = new Kafka({ brokers: ['kafka:9092'] });
const consumer = kafka.consumer({ groupId: 'catalog' });

async function start() {
  await consumer.connect();
  await consumer.subscribe({ topic: 'warehouse.stock-updated' });
  await consumer.run({
    eachMessage: async ({ message }) => {
      const evt = JSON.parse(message.value.toString());
      await productRepository.updateStock(evt.sku, evt.qty);
    }
  });
}
start();
