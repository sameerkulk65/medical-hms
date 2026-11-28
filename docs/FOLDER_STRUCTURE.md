# Medicare HMS – Folder Structure

## Exists now (Stage 2: design only)
```
medicare-hms-v2/
  backend/
    prisma/
      schema.prisma              the full database design (72 tables)
      permissions.matrix.json    roles x permissions, loaded in Stage 4
  docs/
    DATABASE_DESIGN.md           plain-language explanation
    PERMISSIONS.md               the 9-role permission matrix and staff rules
    manual-constraints.sql       extra database safety rules (NOT yet executed)
    FOLDER_STRUCTURE.md          this file
```
Your Medicare HMS v1 (`medicare-hms.zip`, plus `medicare-hms-v1-backup.zip`) is untouched and separate.

## Planned for Stage 3 onward
```
medicare-hms-v2/
  backend/
    prisma/ (schema.prisma, migrations/)
    src/
      config/        environment, database, security settings
      controllers/   one per module: what each URL does
      middleware/    login check, permission check, validation, upload, errors
      routes/        the API URLs
      services/      business rules (staff lifecycle, billing, stock, beds)
      validators/    input rules (Zod)
      utils/         numbering, dates, PDF/CSV helpers
      app.js  server.js
    scripts/         create-super-admin, optional demo data (dev only)
    tests/
    package.json  .env.example
  frontend/
    src/
      components/  pages/  layouts/  hooks/  services/  context/  assets/  styles/
      App.jsx  main.jsx
    index.html  vite.config.js  package.json
  docs/
```
