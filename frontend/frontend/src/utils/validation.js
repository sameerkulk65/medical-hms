export const NAME_PATTERN = /^[A-Za-z]+(?:\s+[A-Za-z]+)*$/;
export const PHONE_10_PATTERN = /^\d{10}$/;
export const GMAIL_PATTERN = /^[^\s@]+@gmail\.com$/i;

export const onlyNameChars = value => String(value || '').replace(/[^A-Za-z ]/g, '');
export const onlyTenDigits = value => String(value || '').replace(/\D/g, '').slice(0, 10);
