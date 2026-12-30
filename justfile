# List the available commands
default:
    @just --list

# Build the pages into dist/
build:
    node build.js

# Run all tests
test:
    node test.js

# Open the sender page in your browser
send: build
    open dist/send.html

# Serve both pages at http://localhost:8080 (the receiver is the front page)
serve port="8080": build
    @echo "Receiver: http://localhost:{{ port }}/   Sender: http://localhost:{{ port }}/send.html"
    python3 -m http.server {{ port }} --bind 127.0.0.1 --directory dist

# Publish both built pages to the public site (the gh-pages branch)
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
