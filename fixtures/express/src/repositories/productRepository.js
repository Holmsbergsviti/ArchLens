const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function findAll(filter) {
  const { rows } = await pool.query('SELECT * FROM products WHERE active = true');
  return rows;
}
async function findById(id) {
  const { rows } = await pool.query('SELECT * FROM products WHERE id = $1', [id]);
  return rows[0];
}
async function insert(p) {
  const { rows } = await pool.query('INSERT INTO products(name, sku) VALUES ($1, $2) RETURNING *', [p.name, p.sku]);
  return rows[0];
}
async function updateStock(sku, qty) {
  await pool.query('UPDATE products SET stock = $2 WHERE sku = $1', [sku, qty]);
}
module.exports = { findAll, findById, insert, updateStock, delete: async (id) => pool.query('DELETE FROM products WHERE id = $1', [id]) };
