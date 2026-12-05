/* eslint-disable @typescript-eslint/no-var-requires */
const path = require("path");
const { NormalModuleReplacementPlugin } = require("webpack");
const CopyPlugin = require("copy-webpack-plugin");
const ForkTsCheckerWebpackPlugin = require("fork-ts-checker-webpack-plugin");
const BuildManifest = require("./webpack.manifest");

const root = path.join(__dirname, "..");
const entry = Object.fromEntries(
    Object.entries({
        background: "background",
        content: "content",
        document: "page",
        options: "options",
        popup: "popup",
    }).map(([bundle, source]) => [bundle, path.join(root, "src", "danmaku", source + ".ts")])
);

module.exports = env => {
    const testBuild = env.testRules === true;
    const rulesFile = path.join(root, testBuild ? "test/fixtures/danmaku-default-rules.json" : "public/danmaku/default-rules.json");
    return {
        entry,
        output: { path: path.join(root, testBuild ? "dist-test" : "dist"), filename: "js/[name].js", clean: true },
        module: {
            rules: [
                { test: /\.ts$/, loader: "ts-loader", exclude: /node_modules/, options: { transpileOnly: true, configFile: "tsconfig-danmaku.json" } },
                { test: /\.css$/, type: "asset/source" },
            ],
        },
        resolve: { extensions: [".ts", ".js"] },
        plugins: [
            new NormalModuleReplacementPlugin(/[\\/]public[\\/]danmaku[\\/]default-rules\.json$/, rulesFile),
            new ForkTsCheckerWebpackPlugin({ typescript: { configFile: path.join(root, "tsconfig-danmaku.json") } }),
            new CopyPlugin({
                patterns: [
                    { from: path.join(root, "public/danmaku"), to: "danmaku", globOptions: { ignore: ["**/default-rules.json"] } },
                    { from: rulesFile, to: "danmaku/default-rules.json" },
                    { from: path.join(root, "public/icons/IconSponsorBlocker*px.png"), to: "icons/[name][ext]" },
                    { from: path.join(root, "LICENSE"), to: "LICENSE", toType: "file" },
                ],
            }),
            new BuildManifest({ browser: env.browser }),
        ],
    };
};
