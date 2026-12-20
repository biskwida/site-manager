// src/builder/copy.ts
// What Claudia says while an owner builds a site in the chat (src/builder/flow.ts). Bulgarian uses the polite "Вие", like src/bot/copy.ts.
// A member chatting in another language gets these translated by the messenger (src/bot/translate.ts); names stay as written (keep()).
import type { Channel } from "../channels/ref";
import type { Lang } from "../domain/types";
import type { ChatBuildStep } from "../wizard/schema";

/** The numbered questions, in order. The first question about website or social media, and the photos at the end, carry no number. */
export const NUMBERED: readonly ChatBuildStep[] = ["name", "type", "address", "hours", "contact", "special", "menu"];

/** What is still missing on a new site: each line tells the owner how to add it by chat. */
export type Todo = "hours" | "menu" | "menu_photos_unread" | "unpriced" | "photos" | "address" | "phone" | "texts";

const BG = {
  intro: "Здравейте! Аз съм Claudia. Ще направя сайта на вашето заведение тук, в чата: задавам 7 кратки въпроса и сайтът е готов след минути.",
  introPart: "Здравейте! Аз съм Claudia. Помагам на заведения със сайта и със социалните мрежи, направо от този чат.",
  skipHint: "На всеки въпрос след първия можете да отговорите с „пропусни“.",
  part: "За какво да ви помагам?\n1. Уебсайт\n2. Социални мрежи (Instagram и Facebook)\n3. И двете\n\nОтговорете с 1, 2 или 3.",
  partUnclear: "Не разбрах. Отговорете с 1 за уебсайт, 2 за социални мрежи или 3 за двете.",
  numbered: (n: number, of: number, q: string) => `Въпрос ${n} от ${of}: ${q}`,
  name: "Как се казва заведението?",
  nameSocial: "Как се казва бизнесът ви?",
  nameBad: "Трябва ми името на заведението, от 2 до 80 знака. Как се казва?",
  type: "Какво е заведението? Например кафене, бар, ресторант или пекарна.",
  address: "Какъв е адресът? Улица, номер и град.",
  hours: "Какво е работното време? Например „пон-пет 8-18, събота 9-14, неделя почивен ден“.",
  contact: "Телефон за връзка и Instagram, ако имате. Например „0888 123 456, @coffique“.",
  special: "С какво е специално мястото? Две-три изречения с ваши думи: какво предлагате, каква е атмосферата, с какво се гордеете.",
  menu: "Менюто. Пратете снимки на менюто или напишете ястията с цени, всяко на нов ред, например „Капучино 3,20“. След снимките напишете „готово“.",
  photos: "Последно: снимки на мястото. Пратете до 10 снимки, първата става корица на сайта. Когато сте готови, напишете „готово“. Ако сега нямате снимки, напишете „пропусни“.",
  niceName: (name: string) => `Приятно ми е, ${name}!`,
  menuPhotoGot: "Получих снимката на менюто. Пратете още или напишете „готово“.",
  placePhotoGot: "Получих снимката. Пратете още или напишете „готово“.",
  photosFull: "Това са достатъчно снимки. Напишете „готово“, за да продължим.",
  photoLater: "Снимките са накрая, ще ви ги поискам след малко.",
  photosWaiting: "Пратете снимки или напишете „готово“.",
  textPlease: "Гласовите съобщения не са включени тук. Моля, напишете отговора.",
  building: "Благодаря! Правя сайта. Отнема около минута.",
  stillBuilding: "Още малко, сайтът се прави в момента.",
  failed: "Нещо се обърка, докато правех сайта. Напишете „готово“ и ще опитам пак.",
  failedSocial: "Нещо се обърка. Напишете пак името на бизнеса и ще опитам отново.",
  resumed: "Продължаваме оттам, докъдето стигнахме.",
  later: "Това ще работи, щом сайтът е готов. Нека първо го довършим.",
  help: (ch: Channel) =>
    `Правим сайта на вашето заведение с няколко въпроса. Отговаряте с текст или с гласово съобщение; „пропусни“ прескача въпрос. ${ch === "tg" ? "/cancel изтрива започнатото, /lang bg|en сменя езика." : "„/cancel“ изтрива започнатото."}`,
  cancelled: (ch: Channel) => `Изтрих започнатото. ${ch === "tg" ? "Когато решите, /new започва отначало." : "Когато решите, напишете /new и започваме отначало."}`,
  tooMany: "Днес от този чат вече са започнати няколко сайта. Опитайте пак утре.",
  busy: "В момента не мога да започна нов сайт. Опитайте пак утре.",
  alreadyLinked: (name: string) => `Този чат вече управлява ${name}. Нов сайт се започва от друг профил.`,
  startHint: "Нямате код? Напишете /new и ще направим сайта на вашето заведение тук, в чата.",
  ready: (name: string, url: string) => `Готово! Сайтът на ${name} е тук:\n${url}`,
  /** After `ready` when the new site is a preview (src/billing/preview.ts); `how` says how it goes live. */
  previewNote: (days: number, changes: number, how: string) => `Засега това е преглед: всеки с линка може да го отвори, на него има лента „Преглед“, а Google още не го показва. Остава ${days} дни и можете да направите до ${changes} промени. ${how}`,
  todoHead: "Какво още липсва:",
  todo: {
    hours: "Работното време е примерно. Напишете ми вашето, например „Работим всеки ден от 8 до 20“.",
    menu: "Менюто е празно. Пратете снимка на менюто или напишете „Добави капучино 3,20“.",
    menu_photos_unread: "Не успях да прочета снимките на менюто. Пратете ги пак тук с текст „това е менюто“.",
    unpriced: "Пропуснах ястията без цена. Напишете ми ги с цените, например „Добави баница 2,50“.",
    photos: "Няма снимки. Пратете снимка с текст „това е корицата“.",
    address: "Няма адрес. Напишете „Адресът е ул. Раковски 5, София“.",
    phone: "Няма телефон. Напишете „Телефонът е 0888 123 456“.",
    texts: "Текстовете са кратки. Напишете ми повече за мястото и ще ги допълня.",
  } satisfies Record<Todo, string>,
  next: (ch: Channel) =>
    `Оттук нататък просто ми пишете какво да променя: „Капучиното става 3,20“, „Затворени сме на 24 декември“, или пратете снимка. Показвам ви промяната и вие я пускате с ✅${ch === "tg" ? "; /undo връща последната" : ""}.`,
  dashboard: (adminUrl: string) => `Табло (пазете линка, той е вашият ключ): ${adminUrl}`,
  socialNext: "Първа стъпка: отворете таблото и свържете Instagram или Facebook. След това ми пращате снимка или ми пишете какво да публикуваме.",
  socialToo: "За публикации в Instagram и Facebook ги свържете от таблото.",
};

const EN: typeof BG = {
  intro: "Hello! I'm Claudia. I'll build your venue's website right here in the chat: 7 short questions and the site is ready in minutes.",
  introPart: "Hello! I'm Claudia. I help venues with their website and their social media, right from this chat.",
  skipHint: "You can answer any question after the first with “skip”.",
  part: "What would you like help with?\n1. A website\n2. Social media (Instagram and Facebook)\n3. Both\n\nReply with 1, 2 or 3.",
  partUnclear: "I didn't catch that. Reply with 1 for a website, 2 for social media or 3 for both.",
  numbered: (n, of, q) => `Question ${n} of ${of}: ${q}`,
  name: "What is the venue called?",
  nameSocial: "What is your business called?",
  nameBad: "I need the venue's name, 2 to 80 characters. What is it called?",
  type: "What kind of place is it? For example a café, a bar, a restaurant or a bakery.",
  address: "What is the address? Street, number and town.",
  hours: "What are the opening hours? For example “Mon-Fri 8-18, Saturday 9-14, Sunday closed”.",
  contact: "A phone number and your Instagram, if you have one. For example “0888 123 456, @coffique”.",
  special: "What makes the place special? Two or three sentences in your own words: what you serve, the atmosphere, what you are proud of.",
  menu: "The menu. Send photos of the menu, or type the dishes with prices, one per line, for example “Cappuccino 3.20”. After the photos, write “done”.",
  photos: "Last thing: photos of the place. Send up to 10 photos; the first one becomes the cover of the site. When you are finished, write “done”. If you have no photos now, write “skip”.",
  niceName: (name) => `Nice to meet you, ${name}!`,
  menuPhotoGot: "Got the menu photo. Send more, or write “done”.",
  placePhotoGot: "Got the photo. Send more, or write “done”.",
  photosFull: "That is enough photos. Write “done” to continue.",
  photoLater: "Photos come at the end; I'll ask for them in a moment.",
  photosWaiting: "Send photos, or write “done”.",
  textPlease: "Voice notes are not enabled here. Please type your answer.",
  building: "Thank you! I'm building the site. It takes about a minute.",
  stillBuilding: "Almost there, the site is being built right now.",
  failed: "Something went wrong while I was building the site. Write “done” and I'll try again.",
  failedSocial: "Something went wrong. Send the name of your business again and I'll retry.",
  resumed: "Let's carry on from where we stopped.",
  later: "That will work once the site is ready. Let's finish it first.",
  help: (ch) => `We are building your venue's website with a few questions. Answer by text or voice note; “skip” skips a question. ${ch === "tg" ? "/cancel deletes what we started, /lang bg|en changes the language." : "“/cancel” deletes what we started."}`,
  cancelled: (ch) => `I deleted what we started. ${ch === "tg" ? "Whenever you like, /new starts again." : "Whenever you like, write /new and we start again."}`,
  tooMany: "Several sites have already been started from this chat today. Please try again tomorrow.",
  busy: "I can't start a new site right now. Please try again tomorrow.",
  alreadyLinked: (name) => `This chat already manages ${name}. A new site is started from another account.`,
  startHint: "No code? Write /new and we will build your venue's website right here in the chat.",
  ready: (name, url) => `Done! The website of ${name} is here:\n${url}`,
  previewNote: (days, changes, how) => `For now this is a preview: anyone with the link can open it, it carries a "Preview" bar, and Google does not show it yet. It stays for ${days} days and you can make up to ${changes} changes. ${how}`,
  todoHead: "What is still missing:",
  todo: {
    hours: "The opening hours are sample hours. Tell me yours, for example “We are open every day from 8 to 20”.",
    menu: "The menu is empty. Send a photo of the menu or write “Add cappuccino 3.20”.",
    menu_photos_unread: "I couldn't read the menu photos. Send them here again with the text “this is the menu”.",
    unpriced: "I left out the dishes without a price. Send them with prices, for example “Add banitsa 2.50”.",
    photos: "There are no photos. Send a photo with the text “this is the cover”.",
    address: "There is no address. Write “The address is 5 Rakovski St, Sofia”.",
    phone: "There is no phone number. Write “The phone is 0888 123 456”.",
    texts: "The texts are short. Tell me more about the place and I'll fill them in.",
  },
  next: (ch) => `From now on just tell me what to change: “Cappuccino is 3.20 now”, “We're closed on 24 December”, or send a photo. I show you the change and you put it live with ✅${ch === "tg" ? "; /undo reverts the last one" : ""}.`,
  dashboard: (adminUrl) => `Dashboard (keep this link, it is your key): ${adminUrl}`,
  socialNext: "First step: open the dashboard and connect Instagram or Facebook. Then send me a photo or tell me what to post.",
  socialToo: "To post on Instagram and Facebook, connect them in the dashboard.",
};

export function builderCopy(lang: Lang): typeof BG {
  return lang === "bg" ? BG : EN;
}

/** The text of a question as it is sent: numbered ("Въпрос 3 от 7: …") for the seven questions, plain for the others. `social`: the owner wants social media only, so the name is the only question. */
export function questionText(lang: Lang, step: ChatBuildStep, social = false): string {
  const c = builderCopy(lang);
  if (step === "part") return c.part;
  if (step === "photos") return c.photos;
  if (step === "building") return c.stillBuilding;
  if (social) return c.nameSocial;
  return c.numbered(NUMBERED.indexOf(step) + 1, NUMBERED.length, c[step]);
}
