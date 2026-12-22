import type { TemplateDef } from "../index";
import { fontVars } from "./fonts";
import { Template } from "./Template";

export const def: TemplateDef = {
  id: "crema",
  name_bg: "Крема",
  name_en: "Crema",
  tagline_bg: "Кремава хартия, еспресо мастило и големи снимки. За specialty кафенета и пекарни.",
  tagline_en: "Cream paper, espresso ink and big photos. For specialty coffee and bakeries.",
  business_types: ["cafe", "restaurant", "bar"],
  // Matcha green on cream paper: 5.9:1 on --cr-bg and 5.4:1 on --cr-bg-2 as text; buttons are espresso ink, never the accent.
  accentDefault: "#1e6e4b",
  fontVars,
  Component: Template,
};
