/* eslint-disable @typescript-eslint/no-require-imports -- temp loads the callable CommonJS export synchronously. */
// temp@0.9 uses the callback and sync rimraf interfaces for its literal paths.
const { callbackify } = require('node:util')
const { rimraf, rimrafSync } = require('rimraf')

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Plain CommonJS packaging adapter.
function optionsFor({ maxBusyTries }) {
  return { glob: false, maxRetries: maxBusyTries }
}

const remove = callbackify(rimraf)
module.exports = (path, options, callback) => remove(path, optionsFor(options), callback)
module.exports.sync = (path, options) => rimrafSync(path, optionsFor(options))
