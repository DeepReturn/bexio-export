# bexio-export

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

You need [Node.js](https://nodejs.org) 22.18 or newer. From a copy of this repository:

```bash
npm install
npm run build
node dist/cli.js --out my-bexio-data
```

It asks for a token. Create one at [developer.bexio.com/pat](https://developer.bexio.com/pat).
A token gives full access to your company's data, so treat it like a password. The tool never saves it.
bexio's tokens expire after 60 days, and you can delete yours as soon as the export is done.

To look around without a bexio account, run `npm run demo`. It exports an invented company to `demo-output`.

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

Not included: PDFs of deliveries, credit notes as separate documents, and imported bank transactions.
We found no way to list these in bexio's API. If you know one, please open an issue.

## Options

```bash
node dist/cli.js --only invoices,contacts      # only some areas
node dist/cli.js --skip payroll --no-pdf       # leave things out
node dist/cli.js --payslips-from 2024-01       # add payslips from this month on
node dist/cli.js verify my-bexio-data          # check that nothing is missing or changed
```

`--help` lists all options. For a scheduled backup, set the `BEXIO_TOKEN` environment variable
instead of typing the token. The exit code is 0 when the export is complete and 2 when something is missing.

CSV files use `;` because Swiss Excel expects it. Change it with `--delimiter ,`. Text that a spreadsheet
would run as a formula gets a leading `'` in the CSV files. The JSON files always keep the original.

## Keep in mind

- The export contains your customers' personal data and possibly salaries. On macOS and Linux only
  your user can read the folder. It is not encrypted.
- You only get what your bexio user is allowed to see. Use an account with full rights for a full export.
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
