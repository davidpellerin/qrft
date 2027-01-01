# List the available commands
default:
    @just --list

# Build the site into dist/
build:
    node build.js

# Run all tests
test:
    node test.js

# Open the page in your browser, without a server
open: build
    open dist/index.html

# Serve the page at http://localhost:8097
serve port="8097": build
    @echo "http://localhost:{{ port }}/"
    python3 -m http.server {{ port }} --bind 127.0.0.1 --directory dist

# Publish main again (merging into main already does this)
publish:
    gh workflow run pages.yml --ref main

# Remove built files
clean:
    rm -rf dist
