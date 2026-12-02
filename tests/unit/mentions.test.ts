// lib/mentions.ts against the prototype's lib/mentions.js on the same inputs:
// the "@" query, the popup's people, and who a comment mentions (chips and a
// typed "@Firstname"), which the server notifies (SEC-18, tests/db/comments).
import { describe, expect, it } from "vitest";
import * as proto from "@prototype/lib/mentions.js";
import { filterMentionPeople, findMentionQuery, mentionedPeople } from "@/lib/mentions";

const PEOPLE = [
  { uid: "demo-omar", name: "Omar Farooq", email: "omar@noor.studio", status: "active" },
  { uid: "demo-amina", name: "Amina Rahman", email: "amina@noor.studio", status: "active" },
  { uid: "demo-yusuf", name: "Yusuf Khan", email: "yusuf@noor.studio", status: "active" },
  { uid: "demo-ola", name: "Ola", email: "ola@x.y", status: "invited" },
  { uid: "", name: "No Id", email: "none@x.y", status: "active" },
];

describe("lib/mentions", () => {
  it.each(["@", "hi @", "hi @am", "(@yu", "email@am", "@a.b-c_d", "@" + "x".repeat(61), "no mention", "@Ömer"])("findMentionQuery(%j)", (text) => {
    expect(findMentionQuery(text)).toEqual(proto.findMentionQuery(text));
  });
  it.each(["", "a", "AM", "noor", "ola", "zzz"])("filterMentionPeople(%j)", (q) => {
    expect(filterMentionPeople(PEOPLE, q)).toEqual(proto.filterMentionPeople(PEOPLE, q));
  });
  it.each([
    "<p>no one</p>",
    '<p><span data-mention-uid="demo-yusuf" contenteditable="false" class="zt-mention">@Yusuf Khan</span> hi</p>',
    "<p>@amina and @Khan, see (@Omar).</p>",
    "<p>email@amina.com isn't one; @aminas isn't either</p>",
    '<p><span data-mention-uid="demo-omar" class="zt-mention">@Amina</span></p>',
    "plain @yusuf text",
    '<p><img src="https://x.y/@omar.png" alt="@omar"></p>',
  ])("mentionedPeople(%j)", (html) => {
    expect(mentionedPeople(html, PEOPLE)).toEqual(proto.mentionedPeople(html, PEOPLE).map((p: { uid: string }) => p.uid));
  });
});
