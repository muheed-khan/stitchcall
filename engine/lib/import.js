function convertCollection(collection, environment) {
  if (!collection || !Array.isArray(collection.item)) throw new Error('Expected a Postman collection');
  const { convert } = require('../../converter');
  return convert(collection, { environment });
}

function registerImport(app, convert = convertCollection) {
  app.post('/api/import/postman', async (req, res) => {
    try {
      const { collection, environment } = req.body || {};
      res.json(await convert(collection, environment));
    } catch (error) {
      if (error.code === 'MODULE_NOT_FOUND') {
        return res.status(503).json({ error: 'Install the converter and its dependencies in converter.' });
      }
      res.status(400).json({ error: error.message });
    }
  });
}

module.exports = { convertCollection, registerImport };
