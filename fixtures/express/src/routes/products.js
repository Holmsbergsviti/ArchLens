/** Product catalogue HTTP routes. */
const express = require('express');
const productService = require('../services/productService');

const router = express.Router();

router.get('/', async (req, res) => {
  res.json(await productService.list(req.query));
});

router.get('/:id', async (req, res) => {
  res.json(await productService.getById(req.params.id));
});

router.post('/', async (req, res) => {
  const created = await productService.create(req.body);
  res.status(201).json(created);
});

router.delete('/:id', productService.remove);

module.exports = router;
