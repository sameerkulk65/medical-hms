// Second half of the demo seed: wards and beds, insurers, policies, admissions,
// discharges, pre-authorizations, claims, settlements and a few documents.
// Called by demo-data.js after the base data exists. Everything goes through the
// same services the application uses and is keyed by a fixed DEMO identifier, so
// running it again creates nothing new.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const fx = require('./demo-fixtures-hospital');

// ---- Generated placeholder files ---------------------------------------------------------------

function crc32(buffer) {
    let crc = 0xffffffff;

    for (const byte of buffer) {
        crc ^= byte;

        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }

    return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
    const length = Buffer.alloc(4);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);

    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));

    return Buffer.concat([length, body, crc]);
}

// A solid-colour card with a lighter header band. No text, so nothing can be mistaken for real data.
function makePng([r, g, b], width = 320, height = 200) {
    const rows = [];

    for (let y = 0; y < height; y += 1) {
        const row = Buffer.alloc(1 + width * 3);
        const band = y < 40;

        for (let x = 0; x < width; x += 1) {
            row[1 + x * 3] = band ? Math.min(255, r + 70) : r;
            row[2 + x * 3] = band ? Math.min(255, g + 70) : g;
            row[3 + x * 3] = band ? Math.min(255, b + 70) : b;
        }

        rows.push(row);
    }

    const header = Buffer.alloc(13);

    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8; // bit depth
    header[9] = 2; // RGB

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
        chunk('IEND', Buffer.alloc(0))
    ]);
}

// A one-page PDF with a line of text, built with correct cross-reference offsets.
function makePdf(text) {
    const content = `BT /F1 20 Tf 60 740 Td (${text.replace(/[()\\]/g, '')}) Tj 0 -34 Td /F1 12 Tf (Fictional placeholder created by the demo seed.) Tj 0 -20 Td (Not a real medical or insurance record.) Tj ET`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ];
    let out = '%PDF-1.4\n';
    const offsets = [];

    objects.forEach((body, index) => {
        offsets.push(Buffer.byteLength(out));
        out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });

    const xref = Buffer.byteLength(out);

    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

    return Buffer.from(out, 'latin1');
}

// ---- Seeding ------------------------------------------------------------------------------------------------

async function seedHospitalData(ctx) {
    const { prisma, actor, at, count, patientIds, employeeIds, dateOnly, services } = ctx;
    const { admissions, insurance, documents } = services;
    const DAY = 86400000;

    // Skip cleanly if the new migrations have not been applied yet.
    const ready = await prisma.$queryRaw`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'patient_documents'`;

    if (!ready[0]) {
        console.log('\nSkipped wards, admissions, insurance and documents: the database does not have the new tables yet.');
        console.log('Apply the pending migrations first:  npm run prisma:deploy   (from backend/), then run this again.');

        return false;
    }

    console.log('Adding wards, admissions, insurance and documents…\n');

    // ---- Wards and beds
    const departments = Object.fromEntries((await prisma.department.findMany({ select: { id: true, name: true } })).map(item => [item.name, item.id]));
    const bedIds = {};

    for (const [code, name, type, floor, department, rooms] of fx.WARDS) {
        let ward = await prisma.ward.findUnique({ where: { code } });

        if (ward) {
            count('wards', false);
        } else {
            ward = await prisma.ward.create({ data: { code, name, type, floor, departmentId: departments[department] || null } });
            count('wards', true);
        }

        for (const [room, beds, rate] of rooms) {
            for (const bedNumber of beds) {
                let bed = await prisma.bed.findUnique({ where: { wardId_bedNumber: { wardId: ward.id, bedNumber: `${room}-${bedNumber}` } } });

                if (bed) {
                    count('beds', false);
                } else {
                    bed = await prisma.bed.create({ data: { wardId: ward.id, bedNumber: `${room}-${bedNumber}`, roomNumber: room, dailyRate: rate } });
                    count('beds', true);
                }

                bedIds[`${code}|${room}|${bedNumber}`] = bed.id;
            }
        }
    }

    // ---- Insurers and policies
    const insurerIds = [];

    for (const spec of fx.INSURERS) {
        let provider = await prisma.insuranceProvider.findUnique({ where: { code: spec.code } });

        if (provider) {
            count('insurers', false);
        } else {
            provider = await prisma.insuranceProvider.create({ data: spec });
            count('insurers', true);
        }

        insurerIds.push(provider.id);
    }

    const policyIds = {};

    for (const [patient, insurer, policyNumber, plan, holder, relationship, from, to, sum, coverage, status] of fx.POLICIES) {
        let policy = await prisma.patientInsurance.findFirst({ where: { policyNumber, patientId: patientIds[patient] } });

        if (policy) {
            count('policies', false);
        } else {
            const created = await insurance.createPolicy({
                patientId: patientIds[patient], providerId: insurerIds[insurer], policyNumber, memberId: `DEMO-M-${policyNumber.slice(-4)}`, planName: plan,
                policyholderName: holder, relationship, validFrom: dateOnly(from), validTo: dateOnly(to), sumInsured: sum, coverageAmount: coverage, isPrimary: true
            });

            policy = { id: created.id };
            count('policies', true);

            if (status !== 'ACTIVE') await prisma.patientInsurance.update({ where: { id: policy.id }, data: { status, isActive: status === 'ACTIVE' } });
        }

        policyIds[policyNumber] = policy.id;
    }

    for (const spec of fx.VERIFICATIONS) {
        const existing = await prisma.insuranceVerification.findFirst({ where: { patientInsuranceId: policyIds[spec.policy], notes: spec.notes }, select: { id: true } });

        if (existing) {
            count('verifications', false);
        } else {
            await insurance.addVerification(policyIds[spec.policy], actor, { isPolicyValid: spec.valid, coverageAvailable: spec.coverage, isEligible: spec.eligible, notes: spec.notes });
            count('verifications', true);
        }
    }

    // ---- Admissions and discharges
    const admissionIds = {};

    for (const spec of fx.ADMISSIONS) {
        let admission = await prisma.admission.findUnique({ where: { admissionNumber: spec.number }, select: { id: true } });

        if (admission) {
            count('admissions', false);
            admissionIds[spec.number] = admission.id;
            continue;
        }

        const doctorUser = { ...actor, role: 'DOCTOR', employeeId: employeeIds[spec.doctor] };
        const bedId = bedIds[`${spec.bed[0]}|${spec.bed[1]}|${spec.bed[2]}`];
        const created = await admissions.createAdmission(
            actor, 'ALL',
            { patientId: patientIds[spec.patient], doctorId: employeeIds[spec.doctor], bedId, admittedAt: at(spec.day, 9, 30), source: spec.source, reason: spec.reason, diagnosisOnAdmission: spec.diagnosis, notes: spec.notes },
            { admissionNumber: spec.number }
        );

        admissionIds[spec.number] = created.id;
        count('admissions', true);

        if (spec.status === 'UNDER_TREATMENT') await admissions.setAdmissionStatus(created.id, 'UNDER_TREATMENT', actor, 'ALL');

        if (spec.discharge) {
            const plan = spec.discharge;

            await admissions.discharge(created.id, doctorUser, 'ALL', {
                dischargedAt: at(plan.day, 11, 0), finalDiagnosis: plan.diagnosis, treatmentSummary: plan.treatment, proceduresPerformed: plan.procedures,
                conditionAtDischarge: plan.condition, medicinesAdvised: plan.medicines, followUpInstructions: plan.followUp,
                followUpDate: plan.followUpDays ? new Date(at(plan.day, 0).getTime() + plan.followUpDays * DAY) : null, notes: plan.notes
            });

            // Housekeeping has finished with the bed.
            await admissions.setBedStatus(bedId, 'AVAILABLE', actor);
            count('discharges', true);
        }
    }

    // ---- Pre-authorizations
    const preauthIds = {};

    for (const spec of fx.PREAUTHS) {
        let row = await prisma.preAuthorization.findUnique({ where: { preAuthNumber: spec.number }, select: { id: true } });

        if (row) {
            count('pre-authorizations', false);
            preauthIds[spec.number] = row.id;
            continue;
        }

        const created = await insurance.createPreAuth(
            actor,
            { patientId: patientIds[spec.patient], patientInsuranceId: policyIds[spec.policy], admissionId: spec.admission ? admissionIds[spec.admission] : null, requestedTreatment: spec.treatment, estimatedCost: spec.estimate, requestedAmount: spec.requested },
            { preAuthNumber: spec.number }
        );

        preauthIds[spec.number] = created.id;

        for (const [status, extra = {}] of spec.flow) {
            await insurance.changePreAuthStatus(created.id, actor, { status, note: extra.note || null, authorizationReference: extra.ref || null, approvedAmount: extra.amount ?? null });
        }

        count('pre-authorizations', true);
    }

    // ---- Claims and settlements
    const claimIds = {};

    for (const spec of fx.CLAIMS) {
        let claim = await prisma.insuranceClaim.findUnique({ where: { claimNumber: spec.number }, select: { id: true } });

        if (claim) {
            count('claims', false);
            claimIds[spec.number] = claim.id;
            continue;
        }

        const invoice = await prisma.invoice.findUnique({ where: { invoiceNumber: spec.invoice }, select: { id: true } });

        if (!invoice) {
            console.log(`  skipped ${spec.number}: invoice ${spec.invoice} is missing`);
            continue;
        }

        const created = await insurance.createClaim(
            actor,
            { patientInsuranceId: policyIds[spec.policy], invoiceId: invoice.id, admissionId: spec.admission ? admissionIds[spec.admission] : null, preAuthorizationId: spec.preauth ? preauthIds[spec.preauth] : null, claimedAmount: spec.amount, notes: 'Demonstration claim (fictional).' },
            { claimNumber: spec.number }
        );

        claimIds[spec.number] = created.id;

        for (const [status, extra = {}] of spec.flow) {
            await insurance.changeClaimStatus(created.id, actor, { status, note: null, approvedAmount: extra.approved ?? null, rejectionReason: extra.reason || null });
        }

        for (const payment of spec.settle) {
            await insurance.addSettlement(created.id, actor, { amount: payment.amount, transactionReference: payment.ref, paymentMode: payment.mode, details: 'DEMO insurance payment (fictional)', receivedAt: new Date() });
        }

        count('claims', true);
    }

    // ---- Documents (placeholder files in the private storage folder)
    const root = documents.storageRoot();

    for (const spec of fx.DOCUMENTS) {
        const key = `demo/${spec.key}.${spec.kind}`;
        const existing = await prisma.document.findUnique({ where: { bucket_storageKey: { bucket: 'patient-documents', storageKey: key } }, select: { id: true } });

        if (existing) {
            count('documents', false);
            continue;
        }

        const bytes = spec.kind === 'png' ? makePng(spec.color) : makePdf(spec.text);
        const target = path.join(root, key);

        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, bytes, { flag: 'w', mode: 0o600 });

        await prisma.$transaction(async tx => {
            const document = await tx.document.create({
                data: {
                    storageProvider: 'local', bucket: 'patient-documents', storageKey: key, category: spec.category, fileName: spec.fileName,
                    mimeType: spec.kind === 'png' ? 'image/png' : 'application/pdf', sizeBytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), uploadedById: actor.id
                }
            });

            await tx.patientDocument.create({
                data: {
                    patientId: patientIds[spec.patient], documentId: document.id, title: spec.title, description: 'Demonstration file (fictional placeholder).',
                    admissionId: spec.admission ? admissionIds[spec.admission] : null, patientInsuranceId: spec.policy ? policyIds[spec.policy] : null, claimId: spec.claim ? claimIds[spec.claim] : null
                }
            });

            await tx.documentAccessLog.create({ data: { documentId: document.id, userId: actor.id, action: 'UPLOAD' } });
        });

        count('documents', true);
    }

    return true;
}

module.exports = { seedHospitalData, makePng, makePdf };
