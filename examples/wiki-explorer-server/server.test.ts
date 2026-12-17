import { expect, it } from "bun:test";
import { extractWikiLinks } from "./server";

const page = new URL(
  "https://en.wikipedia.org/wiki/Python_(programming_language)",
);

it("includes absolute articles and deduplicates mixed link formats", () => {
  const links = extractWikiLinks(
    page,
    `
    <a href="https://en.wikipedia.org/wiki/Guido_van_Rossum">Guido</a>
    <a href="/wiki/Programming_language">Language</a>
    <a href="https://en.wikipedia.org/wiki/Programming_language">Duplicate</a>
    <a href="/wiki/Software">Software</a>
  `,
  );

  expect(links).toEqual([
    {
      url: "https://en.wikipedia.org/wiki/Guido_van_Rossum",
      title: "Guido van Rossum",
    },
    {
      url: "https://en.wikipedia.org/wiki/Programming_language",
      title: "Programming language",
    },
    { url: "https://en.wikipedia.org/wiki/Software", title: "Software" },
  ]);
});

it("skips self-links, fragments, excluded pages and non-article URLs", () => {
  const links = extractWikiLinks(
    page,
    `
    <a href="${page.href}">Self</a>
    <a href="/wiki/Software#History">Section</a>
    <a href="https://en.wikipedia.org/wiki/Category:Software">Category</a>
    <a href="/wiki/Template_talk:Infobox">Template discussion</a>
    <a href="/wiki/Missing_article?action=edit&amp;redlink=1">Red link</a>
    <a href="/wiki/Main_Page">Home</a>
    <a href="https://fr.wikipedia.org/wiki/Python">Other origin</a>
    <a href="/w/index.php">Edit</a>
    <a href="https://[">Malformed</a>
  `,
  );

  expect(links).toEqual([]);
});
