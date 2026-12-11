// Shared input validation patterns for new people (patients, doctors, nurses, self-registration).

const NAME_PATTERN = /^[A-Za-z]+(?:\s+[A-Za-z]+)*$/;
const PHONE_10_PATTERN = /^\d{10}$/;
const GMAIL_PATTERN = /^[a-z0-9._%+-]+@gmail\.com$/i;

const NAME_MESSAGE = 'Only letters (A-Z) and spaces are allowed';
const PHONE_10_MESSAGE = 'Phone number must be exactly 10 digits';
const GMAIL_MESSAGE = 'Email must end with @gmail.com';

module.exports = {
    NAME_PATTERN,
    PHONE_10_PATTERN,
    GMAIL_PATTERN,
    NAME_MESSAGE,
    PHONE_10_MESSAGE,
    GMAIL_MESSAGE
};
