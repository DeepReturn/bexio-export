# bexio-export

[Anleitung auf Deutsch](README.de.md)

Save everything you have in bexio to your own computer: invoices, contacts, bookings, PDFs and
uploaded files, in formats that any other program can read.

- **Read-only.** It only ever asks bexio for data. It cannot change or delete anything.
- **Private.** Data goes from bexio straight to your disk. There is no server in between.
- **Honest about gaps.** Anything that could not be saved is listed, and the export is then marked as incomplete.
- **Quick to update.** Run it again and it only downloads PDFs and files that are new or changed.

This is an independent project. It is not made, approved or supported by bexio AG.

I built this after cancelling my own bexio subscription, so I no longer have an account to run it on.
Development runs against a simulated bexio. If something doesn't work with yours, please
[open an issue](../../issues), without any real customer data. And check your export before you cancel anything.

## Use it

1. Install [Node.js](https://nodejs.org) 22.18 or newer, and [Git](https://git-scm.com/downloads).
2. Create a token at [developer.bexio.com/pat](https://developer.bexio.com/pat).
3. Open a terminal and check what the token can read. This saves nothing:

   ```bash
   npx github:DeepReturn/bexio-export check
   ```

4. Start the export:

   ```bash
   npx github:DeepReturn/bexio-export --out my-bexio-data
   ```

Type the command with `github:DeepReturn/`. This tool is not on npm, so the short name could be someone else's program.

Both commands ask for the token. Nothing appears while you paste it. That is on purpose.
A token gives full access to your company's data, so treat it like a password. The tool never saves it.
bexio's tokens expire after 60 days, and you can delete yours as soon as the export is done.

With many documents the export can take a while, because bexio limits how fast anyone may ask. You can stop it
with Ctrl+C at any time. The same command carries on and skips PDFs and files that are already saved.

To look around without a bexio account, get a copy of this repository and run `npm install` and
`npm run demo`. It exports an invented company to `demo-output`.

## What you get

```
my-bexio-data/
  json/        every record with all fields bexio sent, plus a link to its invoice, project, ...
  csv/         the same as tables, plus journal_readable.csv with account numbers and names
  documents/   PDFs of quotes, orders, invoices, reminders and, if you ask for them, payslips
  files/       your uploaded receipts and documents, by year
  manifest.json   what was saved, what was not, and a checksum of every file
```

| Area | Included |
| --- | --- |
| Sales | Quotes, orders, deliveries, invoices, payments, reminders, comments |
| Purchasing | Bills, bill payments, expenses, purchase orders |
| Accounting | Journal, manual entries, accounts, taxes, VAT periods, business years, bank accounts, bank payments |
| Contacts | Contacts including archived ones, relations, groups, sectors, extra addresses |
| Work | Projects, milestones, packages, timesheets, tasks, notes |
| Other | Items, stock locations, employees, absences, files and where each one is attached |

Not included, because [bexio's API](https://docs.bexio.com) has no documented way to read them:

- Credit notes as separate documents, and PDFs of deliveries and purchase orders
- The lines and totals of purchase orders. Only the supplier, dates, texts and settings are included.
- Imported bank transactions
- Employees who have left, with their absences and payslips. bexio only lists active employees.

Save these by hand in bexio before you cancel. If you know a way to read them, please open an issue.

## If something goes wrong

| Message | What to do |
| --- | --- |
| `bexio rejected the token` | It has expired or was not copied completely. Create a new one. |
| `not available in this account` | You don't use this module, or your bexio user may not see it. In the second case, use a token of a user with full rights. |
| `only sees their own entries` | Entries of other users are missing. Use a token of a user with full rights. |
| `bexio can no longer be reached` | Check your internet connection and run the same command again. |
| `is not empty and is not an earlier export` | Choose a new folder with `--out`. |
| `... problem(s), so this export is not complete` | Run the same command again. If the same problems stay, please [open an issue](../../issues). |

## Options

```bash
# only some areas
npx github:DeepReturn/bexio-export --only invoices,contacts
# leave things out
npx github:DeepReturn/bexio-export --skip payroll --no-pdf
# add payslips from this month on
npx github:DeepReturn/bexio-export --payslips-from 2024-01
# check that nothing is missing or changed
npx github:DeepReturn/bexio-export verify my-bexio-data
```

`--help` lists all options. For a scheduled backup, set the `BEXIO_TOKEN` environment variable
instead of typing the token. The exit code is 0 when the export is complete,
2 when something is missing and 1 when it stopped early.

CSV files use `;` because Swiss Excel expects it. Change it with `--delimiter ,`. Text that a spreadsheet
would run as a formula gets a leading `'` in the CSV files. The JSON files always keep the original.

## Keep in mind

- The export contains your customers' personal data and possibly salaries. On macOS and Linux only
  your user can read the folder. It is not encrypted.
- You only get what your bexio user is allowed to see. Use an account with full rights for a full export.
  If bexio says that your user only sees their own invoices, contacts and so on, the export is marked as incomplete.
- Records deleted in bexio disappear from the tables on the next run. PDFs and files already saved stay.
- Whether this export is enough for your legal duty to keep business records is for you or your accountant to decide.

## Contributing

```bash
npm test            # runs against a simulated bexio, needs no account
npm run typecheck
```

There are no runtime dependencies, and we would like to keep it that way. Endpoints are listed in
[`src/resources.ts`](src/resources.ts). Never put real bexio data in an issue or a test.

## Maintainer

[Luca Kern](https://github.com/LucaKern), [DeepReturn](https://github.com/DeepReturn)

## License

[MIT](LICENSE)
