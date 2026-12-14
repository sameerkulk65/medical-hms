// Revenue figures (totals collected, billed, outstanding, sales and lab income) are for the hospital head only:
// the Super Admin and the Hospital Admin. Every other role, including reception, pharmacy, laboratory and
// accounts staff, still works with individual invoices and sales but is never sent the totals.
const HEAD_ROLES = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'];

function canSeeRevenue(user) {
    return Boolean(user && HEAD_ROLES.includes(user.role));
}

module.exports = { HEAD_ROLES, canSeeRevenue };
