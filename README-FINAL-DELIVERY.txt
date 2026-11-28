MEDICARE HMS V2 - DELIVERY PACKAGE

STARTUP
1. Extract this ZIP into your project folder. This package intentionally excludes .env and node_modules.
2. Preserve your existing backend\.env file. If extracting to a new folder, copy your existing backend\.env into backend\ (do not send it to anyone).
3. Open PowerShell in the extracted project root.
4. Run (once in that PowerShell session if Windows blocks local scripts):
   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
   .\START-MEDICARE.ps1
5. The launcher installs missing npm dependencies, generates Prisma Client, checks migration status without applying migrations, starts backend and frontend in separate visible PowerShell windows, and opens the UI at http://localhost:5174.

DATABASE SAFETY
- The launcher does NOT run prisma migrate reset, db push, seed, or migrate deploy.
- Keep your existing Neon database credentials only in backend\.env.
- Never share backend\.env or commit it.

CURRENT IMPLEMENTED V2 MODULES IN THIS SOURCE PACKAGE
- Authentication and password-change flow
- Patient API and UI
- Staff API and UI (doctor/nurse staff records)
- Dashboard API and UI
- Prisma/PostgreSQL data model and permission middleware

IMPORTANT LIMITATION
This package is an organized runnable snapshot of the supplied V2 source, not a claim that every planned hospital module is complete. The current backend route registration includes auth, patients, dashboard and staff. Appointments, pharmacy, laboratory, billing, insurance, inventory, admissions/bed management, emergency/ambulance, discharge, notifications and analytics still require implementation/integration and end-to-end testing. Do not use it with live patient data or present it as clinically/legally production-certified without the required security, privacy, clinical, backup and compliance review.

TROUBLESHOOTING
- If a service window shows an error, keep it open and share the full error text.
- Backend health endpoint: http://localhost:5000/api/health
- Frontend: http://localhost:5174
- If port 5174 is occupied, stop the other Vite process before starting this package.
