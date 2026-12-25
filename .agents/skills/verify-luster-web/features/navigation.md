# Navigation and language

The main navigation links Gacha, Market and Profile. The site menu lets visitors choose a language and keeps that choice as they browse.

## Sub-features

- Main links select the current tab and retain the language.
- Market cards go to individual coin pages.
- English, Japanese, Simplified Chinese and Korean persist over reload and later visits.
- The header is clear at the top of a page. Once the page scrolls, a translucent surface and a bottom line fade in, and nothing moves.
- An unknown address answers 404 and shows **Page not found** in the chosen language.

## How to get to it (user POV)

Open the site menu and choose a language. Choose **Market**, open a coin, then choose **Profile** and **Gacha**.

## Driving it with verify.ts

```sh
verify drive preferences.spec.ts -g 'all four language choices survive navigation, reload and a visit without lang' --label navigation-language
verify drive response-headers.spec.ts -g 'an unknown address answers 404 with its own title, description and share card' --label unknown-address
verify drive response-headers.spec.ts -g 'pages, images, JSON and the analytics frame send their response headers' --label response-headers
verify drive localized-errors.spec.ts -g 'missing address uses and switches to ja' --label unknown-address-ja
verify drive design-values.spec.ts -g 'the header gains its surface on scroll' --label header-scroll
verify look '/not-a-page?lang=en' --width 1440 --expect-status 404
verify look '/not-a-page?lang=en' --width 390 --expect-status 404
```

Check the translated tabs, the current-page marker and each final URL. Reload Market and Profile and revisit Gacha without `lang` to check that the language stays selected.

## Gotchas

- `--expect-status 404` allows only the page's own 404 and its one console error.
- The redirect from HTTP to HTTPS covers only the public host. A local run stays on HTTP.
- A URL with an explicit `lang` can show that language for one page. Use the language menu to test the saved preference.
