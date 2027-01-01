# List the available commands
default:
    @just --list

# Build the site into dist/
build:
    node build.js

# Run all tests
test:
    node test.js

# Open the page in your browser, ready to send
send: build
    open dist/index.html

# Serve the page at http://localhost:8097
serve port="8097": build
    @echo "http://localhost:{{ port }}/"
    python3 -m http.server {{ port }} --bind 127.0.0.1 --directory dist

# Publish the built page to the public site (the gh-pages branch)
publish: test build
    #!/usr/bin/env bash
    set -euo pipefail
    dir=$(mktemp -d)
    trap 'rm -rf "$dir"' EXIT
    gh repo clone davidpellerin/qrft "$dir/site" -- --quiet --depth 1 --branch gh-pages
    cp dist/index.html dist/send.html "$dir/site/"
    cd "$dir/site"
    git add -A
    if git diff --cached --quiet; then
        echo "The site is already up to date."
        exit 0
    fi
    # Keep the committer's own email address out of the public history.
    login=$(gh api user -q .login)
    email=$(gh api user -q '"\(.id)+\(.login)@users.noreply.github.com"')
    git -c user.name="$login" -c user.email="$email" commit --quiet -m "Update site"
    git push --quiet
    echo "Published. The site updates within a few minutes."

# Remove built files
clean:
    rm -rf dist
