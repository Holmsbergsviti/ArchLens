const { Kafka } = require('kafkajs');
const kafka = new Kafka({ brokers: [process.env.KAFKA_BROKERS] });
const producer = kafka.producer();

async function publishProductChanged(product) {
  await producer.send({ topic: 'catalog.product-changed', messages: [{ value: JSON.stringify(product) }] });
}
module.exports = { publishProductChanged };
