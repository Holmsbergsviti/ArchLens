const express = require('express');
const productsRouter = require('./routes/products');
const healthRouter = require('./routes/health');
const { authenticate } = require('./middleware');

const app = express();
app.use(express.json());
app.use('/api/products', authenticate, productsRouter);
app.use('/health', healthRouter);
require('./jobs/reindex');
require('./workers/stock-consumer');
app.listen(3000);
