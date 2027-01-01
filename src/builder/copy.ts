// src/builder/copy.ts
// What Claudia says while an owner builds a site in the chat (src/builder/flow.ts). Bulgarian uses the polite "Вие", like src/bot/copy.ts.
// A member chatting in another language gets these translated by the messenger (src/bot/translate.ts); names stay as written (keep()).
import type { Channel } from "../channels/ref";
import type { Lang } from "../domain/types";
import type { ChatBuildPart, ChatBuildStep } from "../wizard/schema";
import type { SortField } from "./sort";

/** The numbered questions, in order. The first question about website or social media, and the photos at the end, carry no number. */
export const NUMBERED: readonly ChatBuildStep[] = ["name", "type", "address", "hours", "contact", "special", "menu"];

/** What is still missing on a new site: each line tells the owner how to add it by chat. */
export type Todo = "hours" | "menu" | "menu_photos_unread" | "unpriced" | "photos" | "address" | "phone" | "texts";

const BG = {
  intro: "Здравейте! Аз съм Claudia, асистент с изкуствен интелект. Ще направя сайта на вашето заведение тук, в чата: задавам 7 кратки въпроса и сайтът е готов след минути.",
  introPart: "Здравейте! Аз съм Claudia, асистент с изкуствен интелект. Помагам на заведения със сайта и със социалните мрежи, направо от този чат.",
  /** Sent with the first message, before any answer is stored: what the answers become, and where the privacy policy is. */
  privacy: (url: string) => `Отговорите ви се обработват от изкуствен интелект и отиват на публичния ви сайт или страница, затова не пращайте пароли, данни на карти или чужди лични данни. Повече: ${url}`,
  skipHint: "На всеки въпрос след първия можете да отговорите с „пропусни“.",
  part: "За какво да ви помагам?\n1. Нов уебсайт\n2. Социални мрежи (Instagram и Facebook)\n3. И двете\n4. Вече имам сайт (например WordPress) и искам да го свържа\n\nОтговорете с 1, 2, 3 или 4.",
  partUnclear: "Не разбрах. Отговорете с 1 за нов уебсайт, 2 за социални мрежи, 3 за двете или 4, за да свържете сайта, който вече имате.",
  /** Part "own": the website the owner already has (src/builder/own-site.ts). */
  link: "Какъв е адресът на сайта ви? Например „moeto-kafene.bg“.",
  linkBad: "Трябва ми адресът на сайта, например „moeto-kafene.bg“. Ако нямате сайт, напишете 1 и ще ви направя нов.",
  linkGot: (site: string) => `Записах сайта: ${site}`,
  checkingSite: "Благодаря! Разглеждам сайта ви.",
  linkFailed: (why: string) => `${why}\n\nПратете ми адреса на сайта още веднъж. Ако искате нов сайт вместо това, напишете 1.`,
  ownReady: (name: string, adminUrl: string) => `Приятно ми е, ${name}! Остава една стъпка, тя е в следващото съобщение.\n\nТабло (пазете линка, той е вашият ключ): ${adminUrl}`,
  ownPlugin: (site: string, zip: string) =>
    `Сайтът ${site} е на WordPress, но свързването с едно докосване е изключено на него. Свързва се с малка добавка:\n1. Изтеглете я: ${zip}\n2. В WordPress: Plugins → Add New → Upload Plugin, изберете файла и натиснете Activate.\n3. Отворете Settings → Claudia и натиснете „Generate code“.\n4. Пратете ми тук реда, който се покаже (започва с /connect).\n\nАко нещо не се получи, пишете ми докъде сте стигнали.`,
  ownShopify: (site: string) => `${site} е магазин в Shopify. Напишете ми „Свържи магазина ми в Shopify“ и ще ви кажа следващата стъпка.`,
  ownOther: (site: string) =>
    `Сайтът ${site} не е на WordPress, затова не мога да променям текстовете му направо. Мога да покажа на него менюто, цените и работното ви време, и те се обновяват сами, когато ми пишете тук.\n\nПърва стъпка: пратете ми снимка на менюто. После напишете „Как да сложа менюто на сайта си?“ и ще ви дам кода и къде да го поставите.`,
  ownClaudia: (site: string) => `Сайтът ${site} вече показва меню от Claudia. Ако го управлявате от друг чат, пишете ми оттам.`,
  numbered: (n: number, of: number, q: string) => `Въпрос ${n} от ${of}: ${q}`,
  name: "Как се казва заведението?",
  nameSocial: "Как се казва бизнесът ви?",
  nameBad: "Трябва ми името на заведението, от 2 до 80 знака. Как се казва?",
  type: "Какво е заведението? Например кафене, бар, ресторант или пекарна.",
  address: "Какъв е адресът? Улица, номер и град.",
  /** The address came without its town: asked once, before the next question. */
  whichTown: "В кой град или село е адресът?",
  hours: "Какво е работното време? Например „пон-пет 8-18, събота 9-14, неделя почивен ден“.",
  contact: "Телефон за връзка и Instagram, ако имате. Например „0888 123 456, @vasheto_kafene“.",
  special: "С какво е специално мястото? Две-три изречения с ваши думи: какво предлагате, каква е атмосферата, с какво се гордеете.",
  menu: "Менюто. Пратете снимки на менюто или напишете ястията с цени, всяко на нов ред, например „Капучино 3,20“. Може и снимка на самото ястие: слагам я на него. Когато сте готови, напишете „готово“.",
  photos: "Последно: снимки на мястото. Пратете до 10 снимки, първата става корица на сайта. Когато сте готови, напишете „готово“. Ако сега нямате снимки, напишете „пропусни“.",
  /** The menu question when the owner already typed dishes at an earlier question. */
  menuMore: "Менюто. Ястията, които написахте, са записани. Пратете снимки на менюто или на самите ястия, или допишете още ястия с цени. Когато сте готови, напишете „готово“.",
  niceName: (name: string) => `Приятно ми е, ${name}!`,
  /** What a message was filed under when it was not (only) the answer to the open question: "Записах адреса и работното време." */
  noted: (what: string) => `Записах ${what}.`,
  field: { name: "името", type: "вида на заведението", address: "адреса", hours: "работното време", contact: "контактите", special: "описанието на мястото", menu: "ястията" } satisfies Record<SortField, string>,
  and: "и",
  unclear: "Не открих отговор в това съобщение.",
  /** The owner asked something back instead of answering. */
  askLater: "На въпроси отговарям, щом сайтът е готов; сега само събирам отговорите за него. Ако нямате отговор, напишете „пропусни“.",
  /** The owner sent back the example from the contact question. */
  exampleOnly: "Това беше само моят пример, него не го записвам.",
  /** A change of mind about website / social media, written where the name is asked. */
  partSet: { site: "Добре, уебсайт.", social: "Добре, само социални мрежи.", both: "Добре, уебсайт и социални мрежи.", own: "Добре, свързваме сайта, който имате." } satisfies Record<ChatBuildPart, string>,
  menuGot: "Записах ястията. Допишете още, пратете снимки на менюто или на ястията, или напишете „готово“.",
  /** A photo sent before the photos were asked for: it is kept. */
  photoKept: "Запазих снимката за сайта.",
  menuPhotoKept: "Запазих снимката на менюто.",
  photosHave: (n: number) => (n === 1 ? "Вече имам 1 снимка от вас." : `Вече имам ${n} снимки от вас.`),
  menuPhotoGot: "Получих снимката за менюто. Пратете още или напишете „готово“.",
  placePhotoGot: "Получих снимката. Пратете още или напишете „готово“.",
  photosFull: "Това са достатъчно снимки. Напишете „готово“, за да продължим.",
  photosEnough: "Вече имам достатъчно снимки.",
  photoLater: "Снимките са накрая, ще ви ги поискам след малко.",
  fileUnsupported: "Този файл не мога да отворя тук. Пратете го като снимка или го напишете с думи.",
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
  startHint: "Нямате код? Напишете /new: ще направим сайт на вашето заведение тук, в чата, или ще свържем сайта, който вече имате.",
  ready: (name: string, url: string) => `Готово! Сайтът на ${name} е тук:\n${url}`,
  /** After `ready`: the dishes that got the owner's own photo (sent while the menu was asked for). */
  dishPhotos: (dishes: string[]) => (dishes.length === 1 ? `Сложих снимката ви на „${dishes[0]}“.` : `Сложих снимките ви на: ${dishes.join(", ")}.`),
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
    [
      "Оттук нататък просто ми пишете какво да променя. Например:",
      "• „Капучиното става 3,20“ (нова цена)",
      "• „Добави сандвич с кашкавал за 4,50“ (ново ястие)",
      "• „Днешно предложение: пилешка супа за 4,20“ (оферта за деня)",
      "• „Пусни съобщение: 20% отстъпка на тортите до неделя“ (промоция)",
      "• „Баницата свърши“ или „Затворени сме на 24 декември“",
      "• или пратете снимка и кажете къде да отиде",
      `Показвам ви промяната и вие я пускате с ✅${ch === "tg" ? "; /undo връща последната" : ""}.`,
    ].join("\n"),
  dashboard: (adminUrl: string) => `Табло (пазете линка, той е вашият ключ): ${adminUrl}`,
  socialNext: "Първа стъпка: отворете таблото и свържете Instagram или Facebook. След това ми пращате снимка или ми пишете какво да публикуваме.",
  socialToo: "За публикации в Instagram и Facebook ги свържете от таблото.",
  /** With a link that opens Instagram's own sign-in straight away (the dashboard key is in it, like in the dashboard link). */
  socialNextLink: (url: string) => `Първа стъпка: свържете вашия Instagram с едно докосване:\n${url}\n\nFacebook се свързва от таблото. След това ми пращате снимка или ми пишете какво да публикуваме.`,
  socialTooLink: (url: string) => `За публикации в Instagram го свържете с едно докосване:\n${url}\nFacebook се свързва от таблото.`,
};

const EN: typeof BG = {
  intro: "Hello! I'm Claudia, an AI assistant. I'll build your venue's website right here in the chat: 7 short questions and the site is ready in minutes.",
  introPart: "Hello! I'm Claudia, an AI assistant. I help venues with their website and their social media, right from this chat.",
  privacy: (url) => `Your answers are processed by AI and go on your public site or page, so don't send passwords, card details or other people's personal data. More: ${url}`,
  skipHint: "You can answer any question after the first with “skip”.",
  part: "What would you like help with?\n1. A new website\n2. Social media (Instagram and Facebook)\n3. Both\n4. I already have a website (for example WordPress) and want to connect it\n\nReply with 1, 2, 3 or 4.",
  partUnclear: "I didn't catch that. Reply with 1 for a new website, 2 for social media, 3 for both, or 4 to connect the website you already have.",
  link: "What is the address of your website? For example “my-cafe.com”.",
  linkBad: "I need the address of the website, for example “my-cafe.com”. If you don't have one, write 1 and I'll build you a new site.",
  linkGot: (site) => `Noted your website: ${site}`,
  checkingSite: "Thank you! I'm looking at your website.",
  linkFailed: (why) => `${why}\n\nSend me the address of the website once more. If you'd rather have a new website, write 1.`,
  ownReady: (name, adminUrl) => `Nice to meet you, ${name}! One step left: it's in the next message.\n\nDashboard (keep this link, it is your key): ${adminUrl}`,
  ownPlugin: (site, zip) =>
    `${site} is a WordPress site, but one-tap connecting is turned off on it. A small plugin connects it instead:\n1. Download it: ${zip}\n2. In WordPress: Plugins → Add New → Upload Plugin, choose the file and press Activate.\n3. Open Settings → Claudia and press “Generate code”.\n4. Send me the line it shows here (it starts with /connect).\n\nIf you get stuck, tell me how far you got.`,
  ownShopify: (site) => `${site} is a Shopify store. Write “Connect my Shopify store” and I'll tell you the next step.`,
  ownOther: (site) =>
    `${site} isn't a WordPress site, so I can't change its texts directly. I can show your menu, prices and opening hours on it, and they update by themselves when you write to me here.\n\nFirst step: send me a photo of your menu. Then write “How do I put the menu on my website?” and I'll give you the code and where to paste it.`,
  ownClaudia: (site) => `${site} already shows a menu from Claudia. If you manage it from another chat, write to me there.`,
  numbered: (n, of, q) => `Question ${n} of ${of}: ${q}`,
  name: "What is the venue called?",
  nameSocial: "What is your business called?",
  nameBad: "I need the venue's name, 2 to 80 characters. What is it called?",
  type: "What kind of place is it? For example a café, a bar, a restaurant or a bakery.",
  address: "What is the address? Street, number and town.",
  whichTown: "Which town or city is the address in?",
  hours: "What are the opening hours? For example “Mon-Fri 8-18, Saturday 9-14, Sunday closed”.",
  contact: "A phone number and your Instagram, if you have one. For example “0888 123 456, @yourcafe”.",
  special: "What makes the place special? Two or three sentences in your own words: what you serve, the atmosphere, what you are proud of.",
  menu: "The menu. Send photos of the menu, or type the dishes with prices, one per line, for example “Cappuccino 3.20”. A photo of a dish itself works too: I put it on that dish. When that is all, write “done”.",
  photos: "Last thing: photos of the place. Send up to 10 photos; the first one becomes the cover of the site. When you are finished, write “done”. If you have no photos now, write “skip”.",
  menuMore: "The menu. I have the dishes you typed. Send photos of the menu or of the dishes themselves, or type more dishes with prices. When that is all, write “done”.",
  niceName: (name) => `Nice to meet you, ${name}!`,
  noted: (what) => `Noted: ${what}.`,
  field: { name: "the name", type: "the kind of place", address: "the address", hours: "the opening hours", contact: "the contact details", special: "what makes the place special", menu: "the dishes" },
  and: "and",
  unclear: "I couldn't find an answer in that message.",
  askLater: "I can answer questions once the site is ready; for now I'm only collecting the answers for it. If you have no answer, write “skip”.",
  exampleOnly: "That was only my example, so I'm not saving it.",
  partSet: { site: "OK, a website.", social: "OK, social media only.", both: "OK, a website and social media.", own: "OK, we'll connect the website you have." },
  menuGot: "Noted the dishes. Type more, send photos of the menu or of the dishes, or write “done”.",
  photoKept: "I saved the photo for the site.",
  menuPhotoKept: "I saved the menu photo.",
  photosHave: (n) => (n === 1 ? "I already have 1 photo from you." : `I already have ${n} photos from you.`),
  menuPhotoGot: "Got the photo for the menu. Send more, or write “done”.",
  placePhotoGot: "Got the photo. Send more, or write “done”.",
  photosFull: "That is enough photos. Write “done” to continue.",
  photosEnough: "I have enough photos already.",
  photoLater: "Photos come at the end; I'll ask for them in a moment.",
  fileUnsupported: "I can't open that file here. Send it as a photo, or type it out.",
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
  startHint: "No code? Write /new: we'll build your venue's website right here in the chat, or connect the one you already have.",
  ready: (name, url) => `Done! The website of ${name} is here:\n${url}`,
  dishPhotos: (dishes) => (dishes.length === 1 ? `I put your photo on “${dishes[0]}”.` : `I put your photos on: ${dishes.join(", ")}.`),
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
  next: (ch) =>
    [
      "From now on just tell me what to change. For example:",
      "• “Cappuccino is 3.20 now” (a new price)",
      "• “Add a cheese sandwich for 4.50” (a new dish)",
      "• “Today's special: chicken soup for 4.20” (an offer for the day)",
      "• “Put up a notice: 20% off all cakes until Sunday” (a promotion)",
      "• “The banitsa is sold out” or “We're closed on 24 December”",
      "• or send a photo and say where it goes",
      `I show you the change and you put it live with ✅${ch === "tg" ? "; /undo reverts the last one" : ""}.`,
    ].join("\n"),
  dashboard: (adminUrl) => `Dashboard (keep this link, it is your key): ${adminUrl}`,
  socialNext: "First step: open the dashboard and connect Instagram or Facebook. Then send me a photo or tell me what to post.",
  socialToo: "To post on Instagram and Facebook, connect them in the dashboard.",
  socialNextLink: (url) => `First step: connect your Instagram in one tap:\n${url}\n\nFacebook is connected from the dashboard. Then send me a photo or tell me what to post.`,
  socialTooLink: (url) => `To post on Instagram, connect it in one tap:\n${url}\nFacebook is connected from the dashboard.`,
};

export function builderCopy(lang: Lang): typeof BG {
  return lang === "bg" ? BG : EN;
}

/**
 * The text of a question as it is sent: numbered ("Въпрос 3 от 7: …") for the seven questions, plain for the others. `social`: the
 * owner wants social media only, or has a website to connect, so the name is the only question. `hasMenu`: dishes were typed at an earlier question already.
 */
export function questionText(lang: Lang, step: ChatBuildStep, social = false, hasMenu = false): string {
  const c = builderCopy(lang);
  if (step === "part") return c.part;
  if (step === "link") return c.link;
  if (step === "photos") return c.photos;
  if (step === "building") return c.stillBuilding;
  if (social) return c.nameSocial;
  return c.numbered(NUMBERED.indexOf(step) + 1, NUMBERED.length, step === "menu" && hasMenu ? c.menuMore : c[step]);
}

/** "Записах адреса и работното време." / "Noted: the address and the opening hours.": what a message was filed under. */
export function notedLine(lang: Lang, fields: readonly SortField[]): string {
  const c = builderCopy(lang);
  const names = fields.map((f) => c.field[f]);
  const list = names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${c.and} ${names.at(-1)}`;
  return c.noted(list);
}

/** The contact question's example, in every language it is asked in: never an owner's real phone number or Instagram. */
const EXAMPLE_PHONE = "0888123456";
const EXAMPLE_HANDLES: readonly string[] = ["vasheto_kafene", "yourcafe"];

/** Whether a text holds the example phone number or Instagram name of the contact question (copied back, or kept by mistake). */
export function hasExampleContact(text: string): boolean {
  const t = text.toLowerCase();
  return t.replace(/[\s().\/-]/g, "").includes(EXAMPLE_PHONE) || EXAMPLE_HANDLES.some((h) => t.includes(h));
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const QUESTIONS: readonly string[] = [BG, EN].flatMap((c) => [c.name, c.nameSocial, c.type, c.address, c.whichTown, c.hours, c.contact, c.special, c.menu, c.menuMore, c.photos, c.part, c.link]).map(squash);

/** Whether a message is one of Claudia's own questions sent back (copied, quoted or forwarded): never an answer. */
export function isOwnQuestion(text: string): boolean {
  const t = squash(text);
  return QUESTIONS.some((q) => t.includes(q));
}
