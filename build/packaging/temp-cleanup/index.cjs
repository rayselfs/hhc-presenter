// temp@0.9 uses the callback and sync rimraf interfaces for its literal paths.
const { callbackify } = require('node:util')
const { rimraf, rimrafSync } = require('rimraf')

function optionsFor({ maxBusyTries }) {
  return { glob: false, maxRetries: maxBusyTries }
}

const remove = callbackify(rimraf)
module.exports = (path, options, callback) => remove(path, optionsFor(options), callback)
module.exports.sync = (path, options) => rimrafSync(path, optionsFor(options))
