# Medicare HMS: one container serving the API and the built frontend (SQLite on a mounted volume).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY backend/package*.json backend/
RUN npm --prefix backend ci --include=dev
COPY frontend/frontend/package*.json frontend/frontend/
RUN npm --prefix frontend/frontend ci --include=dev

COPY backend backend
COPY frontend/frontend frontend/frontend
RUN NODE_ENV=development npm --prefix backend run prisma:generate && NODE_ENV=development npm --prefix frontend/frontend run build

ENV NODE_ENV=production SERVE_FRONTEND=true PORT=5000 \
    DATABASE_URL=file:/data/hms.db DOCUMENT_STORAGE_DIR=/data/documents
VOLUME /data
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD node -e "fetch('http://localhost:5000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Apply migrations, seed roles/permissions (idempotent upsert), then start.
CMD ["sh", "-c", "mkdir -p /data/documents && cd backend && npx prisma migrate deploy && node prisma/seed/system-seed.js && node src/server.js"]
