# Third-party notices

This repository contains material from three sources. Read this file before you redistribute the
repository.

## 1. Dataset (not included in this repository)

The 120 restaurants, 3,000 dishes and 40 intents were supplied for the Twiggy Genie challenge
(India AI Open, Round 2). The supplied files include a data README but **no licence file**, so the
dataset is **not** part of this repository and is not relicensed by it. Download the official
archive from the challenge organisers:

```
https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip
```

Extract it to `data/twiggy_genie_v1/` (see README § _Dataset_). The folder is in `.gitignore`.
Do not commit or redistribute the dataset unless the dataset owner gives permission. The importer,
verifier and evaluation scripts in this repository are original code and stay available.

## 2. Food photographs (`services/agent/public/img/food/`)

Nine category photographs come from Wikimedia Commons. Each file was cropped and converted to
WebP at two widths. Those converted files are adaptations, so they stay under the source licence.
The table in [`services/agent/public/img/food/CREDITS.md`](services/agent/public/img/food/CREDITS.md)
gives the Commons title, licence, author and source page for every picture.

| Licence       | Files                                                             | Obligation                                                                |
| ------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| CC BY-SA 4.0  | north-indian, south-indian, street-food, desserts, chinese, thali | Credit the author, link the licence, share adaptations under CC BY-SA 4.0 |
| CC BY-SA 2.0  | seafood                                                           | Same as above, version 2.0                                                |
| CC BY 2.0     | biryani                                                           | Credit the author and link the licence                                    |
| Public domain | chai                                                              | No condition                                                              |

The interface labels every picture as a category photo, not a dish of the restaurant shown. The
SVG illustrations in `services/agent/public/img/cuisine/` were drawn for this project.

## 3. Software dependencies

npm dependencies keep their own licences. They are listed with exact versions in
`package-lock.json`; each package's licence text is in its own `node_modules` directory after
`npm ci` and is not copied into this repository.

The MCP server uses the official `@modelcontextprotocol/sdk`. The agent can use the Vercel AI SDK
when `LLM_API_KEY` is set. Both are used under their published licences.
