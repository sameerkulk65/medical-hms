# MediCore Hospital Management System

Node.js + Express + MongoDB (Mongoose). The front end is plain JavaScript in `public/`, styled like your MediCore sample.

## Features

| Area | What it does |
|---|---|
| Dashboard | Total / occupied / available beds, split into ICU, General and Private. Doctors present by specialty with OPD room. Today's OPD list (patient and department). 7-day admitted vs discharged graph with ratio. Total patients, alerts feed, nurses on duty, pharmacy warnings. |
| Patients | Register, search, admit to a bed, discharge. **Add report image** (PNG, JPG, WEBP or PDF, up to 5 MB). Recovery status: Improving / Stable / **Worsening**. Worsening sends an **SMS** to the doctor in charge, the nurses on duty now, and admin/doctor accounts that have a phone number. |
| Appointments | Book by doctor (OPD comes from the doctor's specialty), double-booking check, check-in / done / cancel. |
| Doctors | Specialty, OPD room, weekly days, fee, in-hospital toggle. |
| Wards | Bed map for ICU, General and Private. Tap a free bed to admit, an occupied bed to open the patient. Discharged beds go to "cleaning" until released. |
| Nurses | Shift roster (Morning 06-14, Evening 14-22, Night 22-06). Shows who is on now and who is next. **Auto-schedule** picks 10 to 15 nurses per day, split evenly across shifts, and can plan up to 7 days ahead. |
| Pharmacy | Name, category, quantity, price, expiry. **Red** row below 200, **green** row at 500 or more (both editable per medicine). Expiry badges for expired and under 60 days. Search, filters, restock. |
| Security | Login with roles (admin, doctor, nurse, pharmacist, receptionist), hashed passwords, JWT, rate-limited login, Helmet headers. |

## Run on your computer

```bash
npm install
cp .env.example .env        # fill in MONGODB_URI and JWT_SECRET
npm run seed                # admin user + sample data (use "npm run seed -- --admin" for the admin only)
npm start                   # http://localhost:3000
```

Default login after seeding: the `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`
(sample data also adds `doctor@hospital.local` and `pharmacy@hospital.local`, password `Demo@12345`). **Change or delete these before real use.**

## Put it on a public URL (Render + MongoDB Atlas, both have free tiers)

1. **Database.** Create a free cluster at mongodb.com/atlas. Add a database user. Under Network Access allow `0.0.0.0/0` (Render's IPs change). Copy the connection string and add a database name, e.g. `.../medicare?retryWrites=true&w=majority`.
2. **Seed once from your computer**, with that Atlas string in `.env`: `npm run seed` (or `npm run seed -- --admin` for a clean start).
3. **Code on GitHub.** Push this folder to a GitHub repository (`.env` is git-ignored).
4. **Render.** New > Web Service > pick the repo. Build `npm install`, start `npm start` (or use `render.yaml`). Add environment variables `MONGODB_URI`, `JWT_SECRET` (long random text), `SMS_PROVIDER` and the SMS keys below.
5. Open the `https://....onrender.com` URL. Free Render services sleep after inactivity, so the first load can take about a minute. Paid plans don't sleep.

Report images are stored inside MongoDB, so they survive redeploys on hosts with no permanent disk. Atlas free tier is 512 MB, so move to files on S3 or similar if you expect many large scans.

## SMS alerts

Set `SMS_PROVIDER` to:
- `console`: only prints messages in the server log (default, for testing).
- `twilio`: set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`.
- `msg91`: set `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID`. In India the message template must be DLT-registered and contain one variable named `VAR1`, which receives the alert text.

Phone numbers of 10 digits get `DEFAULT_COUNTRY_CODE` (91) added. Staff only receive SMS if their doctor / nurse / user record has a phone number.

## Before using with real patients

This is a solid starting point, not a certified medical system. Use HTTPS (Render provides it), strong passwords, restrict the Atlas network list if you can, take backups, and check your legal duties for health data (for India, the DPDP Act and your state rules). Add audit logging and a password-reset flow before go-live.

## Project layout

```
server.js            Express app, security, routing
models/index.js      All Mongoose schemas
routes/              auth, dashboard, patients, reports, doctors, appointments, beds, nurses, pharmacy
services/            sms.js (Twilio / MSG91), notify.js (recovery alerts), util.js (IST dates, shifts)
scripts/seed.js      Admin + sample data
public/              index.html, styles.css, app.js (the interface)
```
