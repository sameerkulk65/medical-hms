// Reads a secret from the terminal without echoing it. Typing the password at a
// prompt avoids shell expansion: in PowerShell, $env:X="ab$cd" silently drops
// "$cd", which stores a different password than the one that was typed.
const readline = require('readline');
const { Writable } = require('stream');

function askHidden(question) {
    return new Promise(resolve => {
        let muted = false;

        const output = new Writable({
            write(chunk, encoding, callback) {
                if (!muted) process.stdout.write(chunk, encoding);
                callback();
            }
        });

        const rl = readline.createInterface({
            input: process.stdin,
            output,
            terminal: true
        });

        rl.question(question, answer => {
            rl.close();
            process.stdout.write('\n');
            resolve(answer);
        });

        muted = true;
    });
}

module.exports = { askHidden };
