#!/bin/bash

# Puurga Deployment Script
# Triggered by GitHub Actions or run manually on the VPS.
# Runs: git pull → install → build → MIGRATE → restart

set -e   # Stop on any error

echo "🚀 Starting Deployment..."

# 1. Navigate to project directory
cd /home/lezoapp/projects/Puurga || exit 1

# 2. Pull latest changes
echo "📥 Pulling latest code..."
git fetch origin main
git reset --hard origin/main

# 3. Install dependencies
echo "📦 Installing frontend dependencies..."
npm install --quiet

echo "📦 Installing backend dependencies..."
cd backend
npm install --quiet

# 4. Run database migrations BEFORE building
#    Uses ts-node so migrations run from source (no compile step needed)
#    Safe to run every deploy — already-applied migrations are skipped.
echo "🗄️  Running database migrations..."
npm run migrate

cd ..

# 5. Build Project
echo "🏗️  Building backend..."
cd backend && npm run build && cd ..

echo "🛡️  Running mandatory security / identity suites..."
cd backend
npm run test:security || { echo "❌ Security tests failed — aborting deploy"; exit 1; }
cd ..

echo "🛡️  Verifying locked desktop sidebar widths..."
npm run verify:layout

echo "🏗️  Building frontend..."
# Keep previous hashed assets so stale browser indexes still resolve (avoids MIME text/html)
PREV_ASSETS="/tmp/puurga-assets-prev-$$"
mkdir -p "$PREV_ASSETS"
cp -a dist/assets/. "$PREV_ASSETS/" 2>/dev/null || true
npm run build
if [ -d "$PREV_ASSETS" ]; then
  cp -n "$PREV_ASSETS"/* dist/assets/ 2>/dev/null || true
  rm -rf "$PREV_ASSETS"
fi
chmod -R a+rX dist 2>/dev/null || true

# 6. Update Nginx config if changed
# NOTE: sites-enabled/puurga is a FILE (not a symlink) — must update BOTH paths
echo "🔧 Updating Nginx config..."
cp /home/lezoapp/projects/Puurga/nginx-puurga-fixed.conf /etc/nginx/sites-available/puurga 2>/dev/null || true
cp /home/lezoapp/projects/Puurga/nginx-puurga-fixed.conf /etc/nginx/sites-enabled/puurga 2>/dev/null || true
sudo nginx -t && sudo systemctl reload nginx || echo "⚠️  Nginx config unchanged or test failed — run: sudo cp nginx-puurga-fixed.conf /etc/nginx/sites-enabled/puurga && sudo nginx -t && sudo systemctl reload nginx"

# 7. Restart backend
echo "🔄 Restarting backend..."
pm2 restart puurga-backend

# 8. Announce pending changelog entries
#    Any .json file in backend/changelog-pending/ is posted now and all users
#    get a notification. Posted files are moved to .posted/ (never re-sent).
#    A posting failure must NOT fail the deploy — rerun manually with:
#      npm run changelog:pending
echo "📣 Posting changelog announcements..."
cd backend && npm run changelog:pending || echo "⚠️  Changelog posting failed — rerun 'npm run changelog:pending' later" ; cd ..

echo ""
echo "✅ Deployment complete!"
echo "   → Migrations applied"
echo "   → Backend rebuilt and restarted"
echo "   → Frontend rebuilt"
