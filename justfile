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

# Serve both pages at http://localhost:8097 (the receiver is the front page)
serve port="8097": build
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

# Publish both built pages to a public S3 bucket, creating it if needed (set AWS_PROFILE to pick an account)
publish-s3: test build
    #!/usr/bin/env bash
    set -euo pipefail
    export AWS_REGION=us-east-1 AWS_PAGER=""
    account=$(aws sts get-caller-identity --query Account --output text)
    # Bucket names are global, so derive one that is stable and unique to the account.
    bucket="qrft-$(printf %s "$account" | shasum -a 256 | cut -c1-12)"
    aws s3api head-bucket --bucket "$bucket" --expected-bucket-owner "$account" >/dev/null 2>&1 ||
        aws s3 mb "s3://$bucket"
    aws s3api put-public-access-block --bucket "$bucket" --expected-bucket-owner "$account" \
        --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=false,RestrictPublicBuckets=false
    aws s3api put-bucket-policy --bucket "$bucket" --expected-bucket-owner "$account" \
        --policy '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::'"$bucket"'/*"}]}'
    for page in index.html send.html; do
        aws s3 cp "dist/$page" "s3://$bucket/$page" --cache-control no-cache
    done
    echo "Receiver: https://$bucket.s3.$AWS_REGION.amazonaws.com/index.html"
    echo "Sender:   https://$bucket.s3.$AWS_REGION.amazonaws.com/send.html"

# Delete the S3 bucket that publish-s3 made (use the same AWS_PROFILE)
teardown-s3:
    #!/usr/bin/env bash
    set -euo pipefail
    export AWS_REGION=us-east-1 AWS_PAGER=""
    account=$(aws sts get-caller-identity --query Account --output text)
    bucket="qrft-$(printf %s "$account" | shasum -a 256 | cut -c1-12)"
    # Remove only our two pages: if anything else is in there, deleting the bucket fails.
    aws s3 rm "s3://$bucket/index.html"
    aws s3 rm "s3://$bucket/send.html"
    aws s3 rb "s3://$bucket"

# Remove built files
clean:
    rm -rf dist
