import type { AppMessage } from "../../app-messages.js";
import { appLanguage, appMessage } from "./messages.js";

// Keep the full keys visible to the per-page catalog builder.
const forms = {
  projectRevisionCount: {
    one: "projectRevisionCountOne",
    few: "projectRevisionCountFew",
  },
  storageResultsQuestion: {
    one: "storageResultsQuestionOne",
    few: "storageResultsQuestionFew",
  },
  storageRevisionsQuestion: {
    one: "storageRevisionsQuestionOne",
    few: "storageRevisionsQuestionFew",
  },
  storageDeleteResults: {
    one: "storageDeleteResultsOne",
    few: "storageDeleteResultsFew",
  },
  storageDeleteRevisions: {
    one: "storageDeleteRevisionsOne",
    few: "storageDeleteRevisionsFew",
  },
  storageWorking: { one: "storageWorkingOne", few: "storageWorkingFew" },
  storageDone: { one: "storageDoneOne", few: "storageDoneFew" },
  storageLoseTex: { one: "storageLoseTexOne", few: "storageLoseTexFew" },
} as const satisfies Record<string, Record<"one" | "few", AppMessage>>;

export function projectCountKey(
  key: keyof typeof forms,
  count: number,
  rules: Intl.PluralRules,
) {
  const category = rules.select(count);
  // The base form also covers "many" for integer counts in Polish and Russian.
  return category === "one" || category === "few" ? forms[key][category] : key;
}

let rules: Intl.PluralRules | undefined;
export function projectCount(key: keyof typeof forms, count: number) {
  rules ??= new Intl.PluralRules(appLanguage());
  return appMessage(projectCountKey(key, count, rules), { count });
}
