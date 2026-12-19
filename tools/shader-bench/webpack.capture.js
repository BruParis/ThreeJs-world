/**
 * Shader bench — bundles capture.ts for Node.
 *
 *   webpack --config webpack.capture.js --env root=<source tree> --env out=<dir>
 *
 * <source tree> is the repo itself or an extracted older commit: the app
 * imports of capture.ts (@client, @core) resolve inside it, while the tools
 * (ts-loader, three) come from this repo's node_modules.
 */

const path = require('path');

module.exports = (env) => {
  const repo = path.resolve(__dirname, '../..');
  const root = path.resolve(env.root || repo);
  const client = path.join(root, 'src/client');

  return {
    mode: 'development',
    devtool: false,
    target: 'node',
    entry: path.join(__dirname, 'capture.ts'),
    output: { path: path.resolve(env.out), filename: 'capture.cjs' },
    resolve: {
      extensions: ['.ts', '.js'],
      alias: { '@core': path.join(client, 'core'), '@client': client },
      modules: [path.join(repo, 'node_modules'), 'node_modules'],
    },
    resolveLoader: { modules: [path.join(repo, 'node_modules')] },
    module: {
      rules: [
        {
          test: /\.ts$/,
          loader: 'ts-loader',
          exclude: /node_modules/,
          options: {
            transpileOnly: true,
            onlyCompileBundledFiles: true,
            configFile: path.join(__dirname, 'tsconfig.json'),
          },
        },
        { test: /\.glsl$/, use: path.join(client, 'webpack/glslIncludeLoader.js') },
      ],
    },
    performance: { hints: false },
    stats: 'errors-warnings',
  };
};
