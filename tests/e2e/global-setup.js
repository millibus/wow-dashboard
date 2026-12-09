'use strict';
const { buildFixtureSite } = require('./build-fixture-site');

module.exports = async () => {
  const dir = await buildFixtureSite();
  console.log(`[e2e] fixture snapshot built at ${dir}`);
};
