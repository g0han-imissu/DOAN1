
const { Pool } = require('pg');


const pool = new Pool({
  user: 'postgres',
  host: 'localhost',
  database: 'prj1',
  password: '123456', 
  port: 5432,
});

pool.on('connect', () => {
  console.log('ok');
});

pool.on('error', (err) => {
  console.error('loi', err);
});

async function query(text, params) {
  try {
    const result = await pool.query(text, params);
    return result.rows;
  } catch (error) {
    console.error('Query error:', error);
    throw error;
  }
}


module.exports = {
  query,
  pool
};