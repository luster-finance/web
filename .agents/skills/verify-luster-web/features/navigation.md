# Navigation and language

The main navigation links Gacha, Market and Profile. The site menu lets visitors choose a language and keeps that choice as they browse.

## Sub-features

- Main links select the current tab and retain the language.
- Market cards go to individual coin pages.
- English, Japanese, Simplified Chinese and Korean persist over reload and later visits.

## How to get to it (user POV)

Open the site menu and choose a language. Choose **Market**, open a coin, then choose **Profile** and **Gacha**.

## Driving it with verify.ts

```sh
verify drive preferences.spec.ts -g 'all four language choices survive navigation, reload and a visit without lang' --label navigation-language
```

Check the translated tabs, the current-page marker and each final URL. Reload Market and Profile and revisit Gacha without `lang` to check that the language stays selected.

## Gotchas

- A URL with an explicit `lang` can show that language for one page. Use the language menu to test the saved preference.
