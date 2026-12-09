const fs = require("node:fs");
const path = require("node:path");

const source = path.resolve(__dirname, "../src");
const destination = path.resolve(__dirname, "../dist");

function copyAssets(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const sourcePath = path.join(directory, entry.name);
    const relativePath = path.relative(source, sourcePath);
    const destinationPath = path.join(destination, relativePath);

    if (entry.isDirectory()) {
      copyAssets(sourcePath);
    } else if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) {
      fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
      fs.copyFileSync(sourcePath, destinationPath);
      console.log(`Copied: ${relativePath}`);
    }
  }
}

fs.mkdirSync(destination, { recursive: true });
copyAssets(source);
