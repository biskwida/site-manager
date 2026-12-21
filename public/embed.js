/*
 * Claudia embed: shows a venue's live menu, specials, hours, announcements, photos and texts on any website
 * (Wix, Squarespace, Webflow, Joomla, a hand-coded or AI-built site). The owner pastes one snippet:
 *
 *   <div data-claudia="menu"></div>
 *   <script src="https://getclaudia.app/embed.js" data-venue="VENUE-CODE" async></script>
 *
 * Blocks: menu, specials, hours, announcements, photos, text:<welcome|footer_note|tagline|about|address|phone|instagram|name>.
 * Options on the script or on a block: data-venue, data-lang="bg|en". Reads the public feed /api/site/<venue>
 * (no cookies, no secrets), re-reads it every minute, and keeps the last good copy when the feed cannot be reached.
 * Each block renders inside a shadow root so the host site's CSS cannot break it; fonts and colours are inherited.
 * Kept pure ASCII (non-ASCII text as \u escapes) so it works on pages in any encoding (windows-1251 too).
 * Mirrors integrations/wordpress/site-manager/includes/class-sm-render.php (same rules, labels and classes).
 */
(function () {
  "use strict";
  var w = window;
  var script = document.currentScript;
  var origin = "https://getclaudia.app";
  try {
    if (script && script.src) origin = new URL(script.src).origin;
  } catch {
    /* keep the default */
  }
  var scriptVenue = script ? script.getAttribute("data-venue") || "" : "";
  var scriptLang = script ? script.getAttribute("data-lang") || "" : "";
  var REFRESH_MS = 60000;
  var WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

  var L = {
    bg: {
      openUntil: "\u041e\u0442\u0432\u043e\u0440\u0435\u043d\u043e \u0434\u043e {time}", opensAt: "\u041e\u0442\u0432\u0430\u0440\u044f \u0434\u043d\u0435\u0441 \u0432 {time}", closedToday: "\u0414\u043d\u0435\u0441 \u0435 \u043f\u043e\u0447\u0438\u0432\u0435\u043d \u0434\u0435\u043d", closedUntil: "\u0417\u0430\u0442\u0432\u043e\u0440\u0435\u043d\u043e \u00b7 \u043e\u0442\u0432\u0430\u0440\u044f {when}",
      specials: "\u0421\u043f\u0435\u0446\u0438\u0430\u043b\u043d\u0438 \u043f\u0440\u0435\u0434\u043b\u043e\u0436\u0435\u043d\u0438\u044f \u0434\u043d\u0435\u0441", specialUntil: "\u0434\u043e {time}", hours: "\u0420\u0430\u0431\u043e\u0442\u043d\u043e \u0432\u0440\u0435\u043c\u0435", closedDay: "\u043f\u043e\u0447\u0438\u0432\u0435\u043d \u0434\u0435\u043d", holidays: "\u041f\u0440\u0435\u0434\u0441\u0442\u043e\u044f\u0449\u0438 \u043f\u043e\u0447\u0438\u0432\u043d\u0438 \u0434\u043d\u0438",
      findUs: "\u041a\u044a\u0434\u0435 \u0441\u043c\u0435", map: "\u041e\u0442\u0432\u043e\u0440\u0438 \u0432 \u043a\u0430\u0440\u0442\u0430\u0442\u0430", call: "\u041e\u0431\u0430\u0434\u0438 \u0441\u0435", soldOutUntil: "\u0418\u0437\u0447\u0435\u0440\u043f\u0430\u043d\u043e \u0434\u043e {when}", allergenLegend: "\u041a\u043e\u0434\u043e\u0432\u0435 \u043d\u0430 \u0430\u043b\u0435\u0440\u0433\u0435\u043d\u0438\u0442\u0435 (\u0415\u0421 1169/2011)",
      noItems: "\u041c\u0435\u043d\u044e\u0442\u043e \u0441\u0435 \u043f\u043e\u0434\u0433\u043e\u0442\u0432\u044f.", unavailable: "\u041c\u0435\u043d\u044e\u0442\u043e \u043d\u0435 \u043c\u043e\u0436\u0435 \u0434\u0430 \u0441\u0435 \u0437\u0430\u0440\u0435\u0434\u0438 \u0432 \u043c\u043e\u043c\u0435\u043d\u0442\u0430.",
    },
    en: {
      openUntil: "Open until {time}", opensAt: "Opens today at {time}", closedToday: "Closed today", closedUntil: "Closed \u00b7 opens {when}",
      specials: "Today's specials", specialUntil: "until {time}", hours: "Opening hours", closedDay: "closed", holidays: "Upcoming closures",
      findUs: "Find us", map: "Open in Maps", call: "Call", soldOutUntil: "Sold out until {when}", allergenLegend: "Allergen codes (EU 1169/2011)",
      noItems: "The menu is being prepared.", unavailable: "The menu cannot be loaded right now.",
    },
  };
  var DAYS = { mon: ["\u043f\u043e\u043d", "Mon"], tue: ["\u0432\u0442", "Tue"], wed: ["\u0441\u0440", "Wed"], thu: ["\u0447\u0435\u0442\u0432", "Thu"], fri: ["\u043f\u0435\u0442", "Fri"], sat: ["\u0441\u044a\u0431", "Sat"], sun: ["\u043d\u0435\u0434", "Sun"] };
  var ALLERGENS = {
    1: ["\u0413\u043b\u0443\u0442\u0435\u043d", "Gluten"], 2: ["\u0420\u0430\u043a\u043e\u043e\u0431\u0440\u0430\u0437\u043d\u0438", "Crustaceans"], 3: ["\u042f\u0439\u0446\u0430", "Eggs"], 4: ["\u0420\u0438\u0431\u0430", "Fish"], 5: ["\u0424\u044a\u0441\u0442\u044a\u0446\u0438", "Peanuts"], 6: ["\u0421\u043e\u044f", "Soybeans"], 7: ["\u041c\u043b\u044f\u043a\u043e", "Milk"],
    8: ["\u042f\u0434\u043a\u0438", "Nuts"], 9: ["\u0426\u0435\u043b\u0438\u043d\u0430", "Celery"], 10: ["\u0413\u043e\u0440\u0447\u0438\u0446\u0430", "Mustard"], 11: ["\u0421\u0443\u0441\u0430\u043c", "Sesame"], 12: ["\u0421\u0443\u043b\u0444\u0438\u0442\u0438", "Sulphites"], 13: ["\u041b\u0443\u043f\u0438\u043d\u0430", "Lupin"], 14: ["\u041c\u0435\u043a\u043e\u0442\u0435\u043b\u0438", "Molluscs"],
  };
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  var CSS =
    ":host{display:block}.sm{margin-bottom:1.5rem}.sm-text{margin-bottom:0}" +
    ".sm{--sm-soft:color-mix(in srgb,currentColor 65%,transparent);--sm-line:color-mix(in srgb,currentColor 12%,transparent);--sm-accent:#2f6b4f;--sm-accent-soft:color-mix(in srgb,var(--sm-accent) 14%,transparent);--sm-warn:#a85a2a;--sm-warn-soft:color-mix(in srgb,var(--sm-warn) 14%,transparent);font-size:1rem;line-height:1.5}" +
    ".sm *,.sm *::before,.sm *::after{box-sizing:border-box}.sm ul,.sm ol{list-style:none;margin:0;padding:0}" +
    ".sm-heading{margin:2rem 0 .5rem;padding-bottom:.5rem;border-bottom:1px solid var(--sm-line);font-size:1.5rem;line-height:1.2}.sm-section:first-child .sm-heading,.sm-specials .sm-heading:first-child,.sm-hours .sm-heading:first-child{margin-top:0}" +
    ".sm-subheading{margin:1.25rem 0 .25rem;font-size:1.125rem}" +
    ".sm-item{display:flex;gap:.75rem;padding:.875rem 0;border-bottom:1px solid var(--sm-line)}.sm-thumb{flex:none;width:64px;height:64px;border-radius:.75rem;object-fit:cover}" +
    ".sm-item-body{flex:1;min-width:0}.sm-item-row{display:flex;align-items:baseline;justify-content:space-between;gap:1rem}" +
    ".sm-item-name{margin:0;font-size:1rem;font-weight:600;overflow-wrap:anywhere}.sm-price{flex:none;font-weight:600;font-variant-numeric:tabular-nums}" +
    ".sm-sold-out .sm-item-name{color:var(--sm-soft)}.sm-sold-out .sm-price{text-decoration:line-through;opacity:.5}.sm-desc{margin:.125rem 0 0;font-size:.875rem;color:var(--sm-soft)}" +
    ".sm-chips{display:flex;flex-wrap:wrap;align-items:center;gap:.375rem;margin-top:.5rem}.sm-chip{display:inline-flex;align-items:center;justify-content:center;min-width:1.5rem;padding:.125rem .5rem;border-radius:999px;font-size:.75rem;font-weight:600;background:var(--sm-line)}" +
    ".sm-chip-sold{background:var(--sm-warn-soft);color:var(--sm-warn)}.sm-chip-until{display:inline-block;margin-top:.5rem;background:var(--sm-accent-soft)}" +
    ".sm-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}" +
    ".sm-legend{margin-top:2rem;padding:1rem;border-radius:1.25rem;background:var(--sm-line)}.sm-legend-title{margin:0;font-size:.75rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--sm-soft)}" +
    ".sm-legend dl{display:grid;grid-template-columns:1fr;gap:.25rem 1.5rem;margin:.75rem 0 0;font-size:.875rem}.sm-legend dl div{display:flex;gap:.5rem}.sm-legend dt{min-width:1.5rem;font-weight:600}.sm-legend dd{margin:0;color:var(--sm-soft)}" +
    ".sm-cards{display:grid;gap:.75rem;margin-top:1rem}.sm-card{overflow:hidden;border-radius:1.25rem;box-shadow:0 0 0 1px var(--sm-accent-soft)}.sm-card-img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover}.sm-card-body{padding:1rem}" +
    ".sm-status{display:flex;align-items:center;gap:.625rem;margin:0 0 .25rem;font-weight:600}.sm-dot{flex:none;width:.625rem;height:.625rem;border-radius:999px;background:var(--sm-warn)}.sm-status-open .sm-dot{background:var(--sm-accent)}.sm-status-later .sm-dot{background:#b7791f}" +
    ".sm-note{margin:0 0 .5rem 1.25rem;font-size:.875rem;color:var(--sm-soft)}" +
    ".sm-table{width:100%;margin-top:.75rem;border-collapse:collapse;font-size:.875rem}.sm-table th{padding:.25rem 1rem .25rem 0;text-align:left;font-weight:400;color:var(--sm-soft);text-transform:capitalize}.sm-table td{padding:.25rem 0;text-align:right;font-variant-numeric:tabular-nums;color:var(--sm-soft)}.sm-table .sm-today th,.sm-table .sm-today td{font-weight:600;color:inherit}" +
    ".sm-holidays li{font-size:.875rem;color:var(--sm-soft)}.sm-holidays strong{color:inherit}.sm-address{margin:.5rem 0}" +
    ".sm-links{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.75rem;font-size:.875rem;font-weight:600}.sm-btn{display:inline-flex;align-items:center;min-height:2.75rem;padding:0 1rem;border-radius:999px;box-shadow:inset 0 0 0 1px var(--sm-line);color:inherit;text-decoration:none}.sm-btn:hover{background:var(--sm-line)}.sm-btn-primary{background:var(--sm-accent);color:#fff;box-shadow:none}" +
    ".sm-announcements{display:flex;flex-wrap:wrap;gap:.5rem}.sm-announcement{padding:.375rem .75rem;border-radius:1rem;background:var(--sm-warn-soft);color:var(--sm-warn);font-size:.875rem;font-weight:500}" +
    ".sm-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:.5rem}.sm-photo{margin:0}.sm-photo img{display:block;width:100%;aspect-ratio:1;border-radius:1rem;object-fit:cover}" +
    ".sm-empty{padding:2rem 0;text-align:center;color:var(--sm-soft)}.sm-notice{padding:.75rem 1rem;border-radius:.75rem;background:var(--sm-warn-soft);color:var(--sm-warn);font-size:.875rem}" +
    "@media (min-width:640px){.sm-cards{grid-template-columns:repeat(2,1fr)}.sm-legend dl{grid-template-columns:repeat(2,1fr)}.sm-grid{grid-template-columns:repeat(3,1fr)}}";

  // ---- helpers ----------------------------------------------------------------------------------

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  /** Only http(s) (and tel: where asked) URLs reach an attribute. */
  function safeUrl(u, allowTel) {
    var s = String(u || "").trim();
    if (/^https?:\/\//i.test(s) || (allowTel && /^tel:[\d+]+$/.test(s))) return esc(s);
    return "";
  }
  function t(lang, key, vars) {
    var s = (L[lang] || L.bg)[key] || key;
    for (var k in vars || {}) s = s.split("{" + k + "}").join(String(vars[k]));
    return s;
  }
  function pick(row, field, lang) {
    var mine = row[field + "_" + lang];
    if (mine) return String(mine);
    return String(row[field + "_bg"] || row[field + "_en"] || "");
  }
  function price(eur, lang) {
    var n = Number(eur || 0).toFixed(2);
    return lang === "en" ? "\u20ac" + n : n.replace(".", ",") + " \u20ac";
  }
  function ms(iso) {
    var v = Date.parse(iso);
    return isNaN(v) ? 0 : v;
  }
  function byPosition(rows) {
    return rows.slice().sort(function (a, b) {
      return (a.position || 0) - (b.position || 0);
    });
  }
  function validTz(tz) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return tz;
    } catch {
      return "Europe/Sofia";
    }
  }
  /** {date: "YYYY-MM-DD", time: "HH:MM", weekday: "mon"} of an instant in the venue's zone. */
  function local(instantMs, tz) {
    var parts = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" })
      .formatToParts(new Date(instantMs))
      .forEach(function (p) {
        parts[p.type] = p.value;
      });
    return { date: parts.year + "-" + parts.month + "-" + parts.day, time: parts.hour + ":" + parts.minute, weekday: String(parts.weekday).slice(0, 3).toLowerCase() };
  }
  /** The instant of a wall-clock date and time in the venue's zone. */
  function zoned(date, time, tz) {
    var d = date.split("-").map(Number);
    var h = time.split(":").map(Number);
    var guess = Date.UTC(d[0], d[1] - 1, d[2], h[0], h[1]);
    for (var i = 0; i < 2; i++) {
      var l = local(guess, tz);
      var ld = l.date.split("-").map(Number);
      var lt = l.time.split(":").map(Number);
      var shown = Date.UTC(ld[0], ld[1] - 1, ld[2], lt[0], lt[1]);
      guess += Date.UTC(d[0], d[1] - 1, d[2], h[0], h[1]) - shown;
    }
    return guess;
  }
  function addDays(date, n) {
    var d = date.split("-").map(Number);
    var x = new Date(Date.UTC(d[0], d[1] - 1, d[2] + n));
    return x.toISOString().slice(0, 10);
  }
  function weekdayOf(date) {
    var d = date.split("-").map(Number);
    return WEEKDAYS[(new Date(Date.UTC(d[0], d[1] - 1, d[2])).getUTCDay() + 6) % 7];
  }
  function formatDate(date, lang) {
    var d = date.split("-");
    if (d.length !== 3) return date;
    return lang === "en" ? Number(d[2]) + " " + MONTHS[Number(d[1]) - 1] + " " + d[0] : d[2] + "." + d[1] + "." + d[0];
  }
  function formatDateTime(instantMs, lang, tz) {
    var l = local(instantMs, tz);
    return formatDate(l.date, lang) + ", " + l.time;
  }
  function holidayOn(date, holidays) {
    for (var i = 0; i < holidays.length; i++) if (holidays[i].date === date) return holidays[i];
    return null;
  }
  function nextOpening(hours, holidays, nowMs, tz) {
    var today = local(nowMs, tz).date;
    for (var i = 0; i < 14; i++) {
      var date = addDays(today, i);
      var dh = hours[weekdayOf(date)];
      if (!dh || holidayOn(date, holidays)) continue;
      var open = zoned(date, String(dh.open).slice(0, 5), tz);
      if (open > nowMs) return open;
    }
    return null;
  }
  function todayStatus(hours, holidays, nowMs, tz) {
    var l = local(nowMs, tz);
    var holiday = holidayOn(l.date, holidays);
    var dh = hours[l.weekday];
    if (dh && !holiday) {
      if (l.time < dh.open) return { state: "opens_later", at: dh.open };
      if (l.time < dh.close) return { state: "open", until: dh.close };
    }
    return { state: "closed", next: nextOpening(hours, holidays, nowMs, tz), holiday: holiday };
  }
  function isSoldOut(i, nowMs) {
    return !!i.sold_out_until && ms(i.sold_out_until) > nowMs;
  }
  function isLiveSpecial(i, nowMs) {
    return !!i.is_special && !!i.active && (!i.special_expires_at || ms(i.special_expires_at) > nowMs);
  }
  function visibleItems(items, nowMs) {
    return items.filter(function (i) {
      return i.active && (!i.is_special || isLiveSpecial(i, nowMs));
    });
  }
  function mediaUrl(state, id) {
    if (!id) return null;
    var m = (state.media || []).filter(function (x) {
      return x.id === id;
    })[0];
    return m && m.public_url ? m.public_url : null;
  }
  function wrap(block, inner, state) {
    var accent = String((state.venue.theme || {}).accent || "");
    if (!/^#[0-9a-fA-F]{6}$/.test(accent)) accent = "#2f6b4f";
    return '<div class="sm sm-' + block + '" style="--sm-accent:' + accent.toLowerCase() + '">' + inner + "</div>";
  }

  // ---- blocks -----------------------------------------------------------------------------------

  function menu(state, nowMs, lang) {
    var tz = validTz(state.venue.tz);
    var items = visibleItems(state.items || [], nowMs);
    var sections = byPosition((state.categories || []).filter(function (c) {
      return c.active;
    }))
      .map(function (c) {
        return [c, byPosition(items.filter(function (i) {
          return i.category_id === c.id;
        }))];
      })
      .filter(function (s) {
        return s[1].length > 0;
      });
    if (!sections.length) return wrap("menu", '<p class="sm-empty">' + esc(t(lang, "noItems")) + "</p>", state);
    var used = {};
    var html = "";
    sections.forEach(function (s) {
      html += '<section class="sm-section"><h2 class="sm-heading">' + esc(pick(s[0], "name", lang)) + '</h2><ul class="sm-items">';
      s[1].forEach(function (i) {
        var sold = isSoldOut(i, nowMs);
        var img = safeUrl(mediaUrl(state, i.image_media_id));
        var name = pick(i, "name", lang);
        var desc = pick(i, "desc", lang);
        html += '<li class="sm-item' + (sold ? " sm-sold-out" : "") + '">';
        if (img) html += '<img class="sm-thumb" src="' + img + '" alt="' + esc(name) + '" loading="lazy" width="64" height="64">';
        html += '<div class="sm-item-body"><div class="sm-item-row"><h3 class="sm-item-name">' + esc(name) + '</h3><span class="sm-price">' + esc(price(i.price_eur, lang)) + "</span></div>";
        if (desc) html += '<p class="sm-desc">' + esc(desc) + "</p>";
        var chips = "";
        if (sold) chips += '<span class="sm-chip sm-chip-sold">' + esc(t(lang, "soldOutUntil", { when: formatDateTime(ms(i.sold_out_until), lang, tz) })) + "</span>";
        (i.allergens || []).forEach(function (a) {
          a = Number(a);
          used[a] = true;
          var label = (ALLERGENS[a] || [String(a), String(a)])[lang === "en" ? 1 : 0];
          chips += '<span class="sm-chip sm-chip-allergen" title="' + esc(label) + '">' + a + '<span class="sm-sr"> ' + esc(label) + "</span></span>";
        });
        if (chips) html += '<div class="sm-chips">' + chips + "</div>";
        html += "</div></li>";
      });
      html += "</ul></section>";
    });
    var codes = Object.keys(used).map(Number).sort(function (a, b) {
      return a - b;
    });
    if (codes.length) {
      html += '<section class="sm-legend"><h2 class="sm-legend-title">' + esc(t(lang, "allergenLegend")) + "</h2><dl>";
      codes.forEach(function (a) {
        html += "<div><dt>" + a + "</dt><dd>" + esc((ALLERGENS[a] || [String(a), String(a)])[lang === "en" ? 1 : 0]) + "</dd></div>";
      });
      html += "</dl></section>";
    }
    return wrap("menu", html, state);
  }

  function specials(state, nowMs, lang) {
    var tz = validTz(state.venue.tz);
    var list = byPosition(visibleItems(state.items || [], nowMs).filter(function (i) {
      return i.is_special;
    }));
    if (!list.length) return "";
    var html = '<h2 class="sm-heading">' + esc(t(lang, "specials")) + '</h2><ul class="sm-cards">';
    list.forEach(function (i) {
      var img = safeUrl(mediaUrl(state, i.image_media_id));
      var name = pick(i, "name", lang);
      var desc = pick(i, "desc", lang);
      html += '<li class="sm-card">';
      if (img) html += '<img class="sm-card-img" src="' + img + '" alt="' + esc(name) + '" loading="lazy">';
      html += '<div class="sm-card-body"><div class="sm-item-row"><h3 class="sm-item-name">' + esc(name) + '</h3><span class="sm-price">' + esc(price(i.price_eur, lang)) + "</span></div>";
      if (desc) html += '<p class="sm-desc">' + esc(desc) + "</p>";
      if (i.special_expires_at) html += '<span class="sm-chip sm-chip-until">' + esc(t(lang, "specialUntil", { time: local(ms(i.special_expires_at), tz).time })) + "</span>";
      html += "</div></li>";
    });
    return wrap("specials", html + "</ul>", state);
  }

  function hoursBlock(state, nowMs, lang) {
    var v = state.venue;
    var tz = validTz(v.tz);
    var hours = v.hours && typeof v.hours === "object" ? v.hours : {};
    var holidays = state.holidays || [];
    var s = todayStatus(hours, holidays, nowMs, tz);
    var text =
      s.state === "open" ? t(lang, "openUntil", { time: s.until }) :
      s.state === "opens_later" ? t(lang, "opensAt", { time: s.at }) :
      s.next ? t(lang, "closedUntil", { when: formatDateTime(s.next, lang, tz) }) : t(lang, "closedToday");
    var cls = s.state === "open" ? "open" : s.state === "opens_later" ? "later" : "closed";
    var html = '<p class="sm-status sm-status-' + cls + '"><span class="sm-dot" aria-hidden="true"></span>' + esc(text) + "</p>";
    if (s.holiday) {
      var note = pick(s.holiday, "note", lang);
      if (note) html += '<p class="sm-note">' + esc(note) + "</p>";
    }
    var today = local(nowMs, tz);
    html += '<h2 class="sm-heading">' + esc(t(lang, "hours")) + '</h2><table class="sm-table"><tbody>';
    WEEKDAYS.forEach(function (d) {
      var dh = hours[d];
      var isToday = d === today.weekday;
      html += "<tr" + (isToday ? ' aria-current="date" class="sm-today"' : "") + '><th scope="row">' + esc(DAYS[d][lang === "en" ? 1 : 0]) + "</th><td>" +
        esc(dh ? String(dh.open).slice(0, 5) + "\u2013" + String(dh.close).slice(0, 5) : t(lang, "closedDay")) + "</td></tr>";
    });
    html += "</tbody></table>";
    var upcoming = holidays.filter(function (h) {
      return String(h.date) >= today.date;
    }).sort(function (a, b) {
      return String(a.date) < String(b.date) ? -1 : 1;
    });
    if (upcoming.length) {
      html += '<h3 class="sm-subheading">' + esc(t(lang, "holidays")) + '</h3><ul class="sm-holidays">';
      upcoming.forEach(function (h) {
        var n = pick(h, "note", lang);
        html += "<li><strong>" + esc(formatDate(String(h.date), lang)) + "</strong>" + (n ? " \u00b7 " + esc(n) : "") + "</li>";
      });
      html += "</ul>";
    }
    var find = v.address ? '<p class="sm-address">' + esc(v.address) + "</p>" : "";
    var links = "";
    var maps = safeUrl(v.maps_url);
    if (maps) links += '<li><a class="sm-btn sm-btn-primary" href="' + maps + '" target="_blank" rel="noopener noreferrer">' + esc(t(lang, "map")) + "</a></li>";
    if (v.phone) {
      var tel = safeUrl("tel:" + String(v.phone).replace(/[^\d+]/g, ""), true);
      if (tel) links += '<li><a class="sm-btn" href="' + tel + '">' + esc(t(lang, "call") + " " + v.phone) + "</a></li>";
    }
    if (v.instagram) {
      var handle = String(v.instagram).trim().replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/^@+/, "").replace(/\/.*$/, "");
      if (handle) links += '<li><a class="sm-btn" href="https://instagram.com/' + esc(encodeURIComponent(handle)) + '" target="_blank" rel="noopener noreferrer">Instagram @' + esc(handle) + "</a></li>";
    }
    if (find || links) html += '<h3 class="sm-subheading">' + esc(t(lang, "findUs")) + "</h3>" + find + (links ? '<ul class="sm-links">' + links + "</ul>" : "");
    return wrap("hours", html, state);
  }

  function announcements(state, nowMs, lang) {
    var live = (state.announcements || []).filter(function (a) {
      return !a.expires_at || ms(a.expires_at) > nowMs;
    });
    if (!live.length) return "";
    var html = '<ul class="sm-announcements">';
    live.forEach(function (a) {
      html += '<li class="sm-announcement">' + esc(pick(a, "text", lang)) + "</li>";
    });
    return wrap("announcements", html + "</ul>", state);
  }

  function photos(state) {
    var gallery = byPosition((state.media || []).filter(function (m) {
      return m.is_gallery && safeUrl(m.public_url);
    }));
    if (!gallery.length) return "";
    var name = String(state.venue.name || "");
    var html = '<ul class="sm-grid">';
    gallery.forEach(function (m, n) {
      html += '<li><figure class="sm-photo"><img src="' + safeUrl(m.public_url) + '" alt="' + esc((name + ", " + (n + 1)).trim()) + '" loading="lazy"></figure></li>';
    });
    return wrap("photos", html + "</ul>", state);
  }

  function text(state, key, lang) {
    var v = state.venue;
    var value = "";
    if (key === "welcome" || key === "footer_note") {
      var row = (state.texts || []).filter(function (x) {
        return x.key === key;
      })[0];
      value = row ? pick(row, "text", lang) : "";
    } else if (key === "tagline" || key === "about") value = pick(v, key, lang);
    else if (key === "address" || key === "phone" || key === "instagram") value = String(v[key] || "");
    else if (key === "name") value = String(v.name || "");
    return value ? '<span class="sm sm-text sm-text-' + esc(key) + '">' + esc(value) + "</span>" : "";
  }

  /** The HTML of one block ("menu", "hours", "text:about", ...) for a feed state; "" when there is nothing to show. */
  function render(block, state, nowMs, lang) {
    if (block === "menu") return menu(state, nowMs, lang);
    if (block === "specials") return specials(state, nowMs, lang);
    if (block === "hours") return hoursBlock(state, nowMs, lang);
    if (block === "announcements") return announcements(state, nowMs, lang);
    if (block === "photos") return photos(state);
    if (block.indexOf("text:") === 0) return text(state, block.slice(5), lang);
    return "";
  }

  // ---- mounting ---------------------------------------------------------------------------------

  var feeds = {};
  function load(venue) {
    var f = feeds[venue];
    if (!f) {
      f = feeds[venue] = { state: null, failed: false, nodes: [], timer: null };
      var tick = function () {
        fetch(origin + "/api/site/" + encodeURIComponent(venue), { credentials: "omit", cache: "no-store" })
          .then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            return r.json();
          })
          .then(function (j) {
            if (!j || !j.state || !j.state.venue) throw new Error("bad feed");
            f.state = j.state;
            f.failed = false;
          })
          .catch(function () {
            f.failed = true;
          })
          .then(function () {
            f.nodes.forEach(paint);
          });
      };
      tick();
      f.timer = setInterval(tick, REFRESH_MS);
    }
    return f;
  }

  function paint(node) {
    var f = feeds[node.venue];
    if (!f.state) {
      // Never loaded: only the menu says so (an empty specials/announcements block is normal).
      if (f.failed && node.block === "menu") node.root.innerHTML = "<style>" + CSS + '</style><p class="sm sm-notice">' + esc(t(node.lang || "bg", "unavailable")) + "</p>";
      return;
    }
    var lang = node.lang === "bg" || node.lang === "en" ? node.lang : f.state.venue.default_lang === "en" ? "en" : "bg";
    node.root.innerHTML = "<style>" + CSS + "</style>" + render(node.block, f.state, Date.now(), lang);
  }

  function mount(el) {
    if (el.__claudia) return;
    var block = String(el.getAttribute("data-claudia") || "").trim().toLowerCase();
    var venue = String(el.getAttribute("data-venue") || scriptVenue).trim().toLowerCase();
    if (!block || !/^[a-z0-9-]{1,64}$/.test(venue)) return;
    var root = el.attachShadow ? el.attachShadow({ mode: "open" }) : el;
    var node = { el: el, root: root, block: block, venue: venue, lang: String(el.getAttribute("data-lang") || scriptLang).trim().toLowerCase() };
    el.__claudia = node;
    var f = load(venue);
    f.nodes.push(node);
    paint(node);
  }

  function scan() {
    var els = document.querySelectorAll("[data-claudia]");
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }

  var api = (w.Claudia = w.Claudia || {});
  api.render = render;
  api.scan = scan;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
  else scan();
  // Site builders (Wix, Squarespace, Webflow) add sections after load; pick up blocks that appear later.
  if (w.MutationObserver && !api.observing) {
    api.observing = true;
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  }
})();
