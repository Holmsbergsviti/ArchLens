const axios = require('axios');
const BASE = process.env.PRICING_API_URL;

exports.getPrice = async (id) => {
  const { data } = await axios.get(`${BASE}/prices/${id}`);
  return data.amount;
};
