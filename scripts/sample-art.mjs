// Makes the sample store's product pictures: Lil Drummer Boi's dog, laid onto simple drawn goods, one light and
// one palette throughout. The art it uses is in scripts/sample-art/ (see the note in LICENSE: it is not MIT).
// It lays every picture out on one page, photographs that page with headless Chrome, and cuts it up with ffmpeg.
// Needs Chrome (or CHROME=/path/to/it) and ffmpeg. Only the sample pictures need this; the store itself does not.
// Run after editing: node scripts/sample-art.mjs
// A real band replaces every one of these with photos from the admin.
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SRC = pathToFileURL(resolve("scripts/sample-art")).href;
const C = { ink: "#1b1211", snow: "#f6efe4", bone: "#e9dcc5", red: "#a5142a", deep: "#6d0f1d", night: "#16213f", gold: "#d9a441", pine: "#1f4a38", brown: "#6b3f22", steel: "#b9b6b0", black: "#1d1a1a" };

/* ---------- small helpers ---------- */
let uid = 0;
const pic = (file, x, y, w, h, extra = "") => `<image href="${SRC}/${file}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" ${extra}/>`;
const fill = (file, x, y, w, h, extra = "") => `<image href="${SRC}/${file}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" ${extra}/>`;
const clip = (shape, inner) => { const id = `c${uid++}`; return `<clipPath id="${id}">${shape}</clipPath><g clip-path="url(#${id})">${inner}</g>`; };
const word = (x, y, t, size = 30, color = C.snow, extra = "") => `<text x="${x}" y="${y}" font-family="Rockwell, 'Rockwell Std', 'Roboto Slab', Georgia, serif" font-size="${size}" font-weight="700" fill="${color}" text-anchor="middle" letter-spacing="1.5" ${extra}>${t}</text>`;
const lines = (x, y, step, rows, size, color) => rows.map((t, i) => word(x, y + i * step, t, size, color)).join("");
const SHADOW = `filter="url(#lift)"`;

// The dog on cloth: the photo cut-outs print in full colour; the woodcut prints its cream ink only.
const sitting = (x, y, w) => pic("sitting.png", x, y, w, w * 1.31);
const standing = (x, y, w) => pic("standing.png", x, y, w, w * 1.124);
const lounging = (x, y, w) => pic("lounging.png", x, y, w, w * 0.859);
const snowman = (x, y, w) => pic("snowman.png", x, y, w, w * 0.83);
const woodcut = (x, y, w, ink = "cream") => pic("woodcut.jpg", x, y, w, w * 1.47, `filter="url(#${ink})"`);

/* ---------- garments: a shape, soft folds, a seam ---------- */
const cloth = (d, color, folds, seams) => `<g ${SHADOW}><path d="${d}" fill="${color}"/>${clip(`<path d="${d}"/>`, `<g fill="none" stroke="#000" stroke-opacity=".20" stroke-width="16" filter="url(#soft)">${folds}</g><path d="${d}" fill="url(#body)"/>`)}<g fill="none" stroke="#000" stroke-opacity=".28" stroke-width="2.5">${seams}</g></g>`;
const TEE = "M300 130Q400 200 500 130L640 185L745 350L640 410L598 345Q606 520 600 715Q400 735 200 715Q194 520 202 345L160 410L55 350L160 185Z";
const tee = (color) => cloth(TEE, color, `<path d="M215 330Q260 420 230 520M585 330Q545 430 575 540M300 705Q330 620 310 560M500 700Q470 640 492 590"/>`, `<path d="M300 130Q400 232 500 130M312 141Q400 214 488 141"/><path d="M202 345Q190 270 214 205M598 345Q610 270 586 205"/>`);
const longsleeve = (color) => cloth("M300 130Q400 200 500 130L632 180Q690 330 735 640L655 662Q630 500 598 380Q606 560 600 720Q400 738 200 720Q194 560 202 380Q170 500 145 662L65 640Q110 330 168 180Z", color, `<path d="M215 330Q260 420 230 520M585 330Q545 430 575 540M130 420Q160 470 140 560M670 420Q640 470 660 560"/>`, `<path d="M300 130Q400 232 500 130M312 141Q400 214 488 141"/><path d="M202 380Q190 280 214 205M598 380Q610 280 586 205"/><path d="M70 612L150 634M730 612L650 634"/>`);
const crewneck = (color) => cloth("M300 140Q400 195 500 140L640 190Q705 330 740 610L650 640Q625 490 600 400L604 720Q400 738 196 720L200 400Q175 490 150 640L60 610Q95 330 160 190Z", color, `<path d="M215 350Q265 440 230 540M585 350Q540 440 575 550M125 420Q160 470 135 540M675 420Q640 470 665 540"/>`, `<path d="M300 140Q400 228 500 140M308 152Q400 206 492 152"/><path d="M197 672Q400 690 603 672M66 575L142 602M734 575L658 602"/>`);
const hoodie = (color) => cloth("M285 165Q300 60 400 60Q500 60 515 165L640 205Q705 340 740 620L650 648Q625 500 600 410L604 730Q400 746 196 730L200 410Q175 500 150 648L60 620Q95 340 160 205Z", color, `<path d="M215 360Q265 440 230 540M585 360Q540 440 575 550M125 430Q160 480 135 550M675 430Q640 480 665 550"/>`, `<path d="M285 165Q400 285 515 165M318 170Q330 100 400 98Q470 100 482 170Q400 240 318 170"/><path d="M280 600L520 600L560 722M280 600L240 722"/><path d="M365 225V330M435 225V322" stroke="${C.snow}" stroke-opacity=".85" stroke-width="6"/><path d="M197 690Q400 706 603 690"/>`);

/* ---------- objects ---------- */
const vinyl = (cx, cy, r, color, art) => `<g ${SHADOW}><circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>${[0.93, 0.85, 0.77, 0.69, 0.61, 0.53].map((k) => `<circle cx="${cx}" cy="${cy}" r="${r * k}" fill="none" stroke="#fff" stroke-opacity=".13" stroke-width="2"/>`).join("")}<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#sheen)"/>${clip(`<circle cx="${cx}" cy="${cy}" r="${r * 0.36}"/>`, fill(art, cx - r * 0.36, cy - r * 0.36, r * 0.72, r * 0.72))}<circle cx="${cx}" cy="${cy}" r="7" fill="${C.snow}"/></g>`;
const sleeve = (art, x, y, w, title, bar = C.ink, text = C.snow) => `<g ${SHADOW}>${clip(`<rect x="${x}" y="${y}" width="${w}" height="${w}"/>`, fill(art, x, y, w, w))}${title ? `<rect x="${x}" y="${y + w - 58}" width="${w}" height="58" fill="${bar}"/>${word(x + w / 2, y + w - 19, title, 27, text)}` : ""}</g>`;
const lp = (art, color, title, bar, text) => `${vinyl(520, 400, 232, color, art)}${sleeve(art, 70, 150, 500, title, bar, text)}`;
const cassette = (art) => `<g ${SHADOW}><rect x="90" y="200" width="620" height="400" rx="22" fill="${C.red}"/><rect x="125" y="232" width="550" height="262" rx="10" fill="${C.snow}"/>${clip(`<rect x="125" y="232" width="550" height="150" rx="10"/>`, fill(art, 125, 205, 550, 550))}<rect x="215" y="398" width="370" height="78" rx="39" fill="${C.ink}"/><circle cx="280" cy="437" r="27" fill="${C.snow}"/><circle cx="520" cy="437" r="27" fill="${C.snow}"/><circle cx="280" cy="437" r="11" fill="${C.ink}"/><circle cx="520" cy="437" r="11" fill="${C.ink}"/><path d="M210 600l28-72h324l28 72z" fill="${C.deep}"/></g>`;
const cd = (art) => `<g ${SHADOW}><circle cx="545" cy="400" r="205" fill="#d9d9de"/><circle cx="545" cy="400" r="205" fill="url(#rainbow)"/><circle cx="545" cy="400" r="34" fill="${C.bone}"/></g>${sleeve(art, 95, 180, 440, "SILENT NIGHT, LOUD DOG", C.night)}`;
const poster = (art, title, sub, bg = C.night, text = C.snow, inner = "") => `<g ${SHADOW}><rect x="165" y="60" width="470" height="680" fill="${bg}"/>${art ? clip(`<rect x="185" y="80" width="430" height="510"/>`, fill(art, 185, 80, 430, 510)) : ""}${inner}</g>${word(400, 646, title, 32, text)}${word(400, 694, sub, 17, text)}`;
const riso = () => `<g ${SHADOW}><rect x="85" y="190" width="630" height="420" fill="${C.snow}"/>${fill("woodwide.jpg", 105, 210, 590, 335)}</g>${word(400, 588, "THE FIRST NOEL", 26, C.night)}`;
const ticket = (title, when, art, bg = C.red) => `<g ${SHADOW}><path d="M80 240H720V360a40 40 0 0 0 0 80V560H80V440a40 40 0 0 0 0-80Z" fill="${bg}"/><path d="M500 250V550" stroke="${C.snow}" stroke-width="4" stroke-dasharray="10 12"/></g>${clip(`<path d="M512 240H720V360a40 40 0 0 0 0 80V560H512Z"/>`, fill(art, 480, 210, 300, 380))}${word(300, 330, "LIL DRUMMER BOI", 32)}${word(300, 400, title, 25, C.gold)}${word(300, 470, when, 20)}${word(300, 512, "ADMIT ONE, AND A DOG", 16)}`;

const cap = (color, front) => `<g ${SHADOW}><path d="M175 470Q165 215 400 205Q635 215 625 470Q400 430 175 470Z" fill="${color}"/><path d="M175 470Q400 430 625 470Q700 520 660 575Q400 480 140 575Q100 520 175 470Z" fill="${color}"/><path d="M175 470Q400 430 625 470Q700 520 660 575Q400 480 140 575Q100 520 175 470Z" fill="#000" fill-opacity=".22"/><g fill="none" stroke="#000" stroke-opacity=".3" stroke-width="3"><path d="M400 205V440M290 225Q262 330 270 450M510 225Q538 330 530 450"/></g><circle cx="400" cy="203" r="12" fill="#000" fill-opacity=".45"/></g>${front}`;
const beanie = () => `<g ${SHADOW}><path d="M190 500Q180 210 400 205Q620 210 610 500Z" fill="${C.red}"/><g stroke="#000" stroke-opacity=".16" stroke-width="5" fill="none">${[240, 290, 340, 400, 460, 510, 560].map((x) => `<path d="M${x} 490Q${400 + (x - 400) * 0.9} 300 ${400 + (x - 400) * 0.45} 220"/>`).join("")}</g><rect x="165" y="470" width="470" height="118" rx="22" fill="${C.snow}"/><circle cx="400" cy="180" r="55" fill="${C.snow}"/><circle cx="400" cy="180" r="55" fill="url(#ball)"/></g>${word(400, 543, "LOUD DOG", 40, C.red)}`;
const PAISLEY = (color) => `<g fill="none" stroke="${color}" stroke-width="4">${Array.from({ length: 56 }, (_, i) => { const x = 60 + (i % 8) * 100 + (Math.floor(i / 8) % 2) * 50, y = 130 + Math.floor(i / 8) * 80, r = (i * 47) % 360; return `<g transform="translate(${x} ${y}) rotate(${r})"><path d="M0 -24Q26 -14 18 12Q8 32 -12 20Q-26 6 -8 -4Q4 -8 0 -24Z"/><circle cx="0" cy="8" r="4"/><circle cx="30" cy="-26" r="2.5"/></g>`; }).join("")}</g>`;
const bucket = () => { const d = "M255 270Q400 215 545 270L590 440Q700 500 690 560Q400 640 110 560Q100 500 210 440Z"; return `<g ${SHADOW}><path d="${d}" fill="${C.black}"/>${clip(`<path d="${d}"/>`, PAISLEY(C.snow))}<path d="${d}" fill="url(#body)"/><path d="M210 440Q400 500 590 440" fill="none" stroke="#000" stroke-opacity=".6" stroke-width="5"/></g>`; };
const bandana = () => { const d = "M90 210H710L400 650Z"; return `<g ${SHADOW}><path d="${d}" fill="${C.black}"/>${clip(`<path d="${d}"/>`, PAISLEY(C.snow))}<path d="M150 240H650L400 595Z" fill="none" stroke="${C.snow}" stroke-width="4"/></g><g ${SHADOW}><circle cx="400" cy="355" r="98" fill="${C.red}"/>${clip(`<circle cx="400" cy="355" r="92"/>`, `<rect x="300" y="255" width="200" height="200" fill="${C.snow}"/>${sitting(318, 268, 164)}`)}</g>`; };
const sock = (dx) => { const d = `M${230 + dx} 130H${360 + dx}V430L${470 + dx} 540Q${505 + dx} 600 ${440 + dx} 640Q${385 + dx} 660 ${345 + dx} 620L${230 + dx} 500Z`; const flake = (x, y) => `<g transform="translate(${x} ${y})" stroke="${C.snow}" stroke-width="6" stroke-linecap="round">${[0, 60, 120].map((a) => `<path d="M-24 0H24M-15 -9L-24 0L-15 9M15 -9L24 0L15 9" transform="rotate(${a})" fill="none"/>`).join("")}</g>`; return `<g ${SHADOW}><path d="${d}" fill="${C.red}"/>${clip(`<path d="${d}"/>`, `<rect x="${200 + dx}" y="120" width="200" height="52" fill="${C.snow}"/>${[205, 385, 470].map((y) => `<path d="M${215 + dx} ${y}${"l12 -14l12 14".repeat(14)}" fill="none" stroke="${C.snow}" stroke-width="6"/>`).join("")}${flake(295 + dx, 295)}${flake(390 + dx, 560)}`)}<path d="${d}" fill="url(#body)"/></g>`; };
const tag = (x, y, rows, rot = 0) => `<g transform="translate(${x} ${y}) rotate(${rot})"><g ${SHADOW}><rect x="-62" y="0" width="124" height="215" rx="60" fill="${C.steel}"/><rect x="-62" y="0" width="124" height="215" rx="60" fill="url(#sheen)"/><rect x="-53" y="9" width="106" height="197" rx="52" fill="none" stroke="#000" stroke-opacity=".28" stroke-width="3"/><circle cx="0" cy="27" r="9" fill="${C.ink}"/></g>${lines(0, 84, 32, rows, 19, "#3b3835")}</g>`;
const drum = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})"><g ${SHADOW}><path d="M-100 -45V55Q0 100 100 55V-45Z" fill="${C.red}"/><path d="M-100 -45V55Q0 100 100 55V-45Z" fill="url(#body)"/><path d="M-100 38Q0 84 100 38V58Q0 104 -100 58Z" fill="${C.gold}"/><ellipse cx="0" cy="-45" rx="104" ry="36" fill="${C.gold}"/><ellipse cx="0" cy="-48" rx="92" ry="29" fill="${C.snow}"/><g stroke="${C.gold}" stroke-width="7"><path d="M-66 -18V68M0 -10V82M66 -18V68"/></g><g stroke="${C.brown}" stroke-width="9" stroke-linecap="round"><path d="M-70 -80L50 -40M70 -80L-50 -40"/></g></g></g>`;
const roundel = (x, y, r, bg, inner) => `<g ${SHADOW}><circle cx="${x}" cy="${y}" r="${r}" fill="${C.gold}"/><circle cx="${x}" cy="${y}" r="${r - 8}" fill="${bg}"/>${clip(`<circle cx="${x}" cy="${y}" r="${r - 8}"/>`, inner)}</g>`;
const pins = () => `<g ${SHADOW}><rect x="130" y="110" width="540" height="580" rx="10" fill="${C.snow}"/></g>${word(400, 650, "LIL DRUMMER BOI", 28, C.red)}${roundel(400, 260, 118, C.pine, sitting(312, 158, 176))}${drum(265, 485, 0.92)}<g transform="translate(535 392) scale(.92)">${tag(0, 0, ["LOUD", "DOG"], 8)}</g>`;
const patch = () => `<g ${SHADOW}><circle cx="400" cy="400" r="270" fill="${C.red}"/><circle cx="400" cy="400" r="250" fill="none" stroke="${C.snow}" stroke-width="5" stroke-dasharray="16 9"/>${clip(`<circle cx="400" cy="400" r="222"/>`, `<rect x="170" y="170" width="460" height="460" fill="${C.night}"/>${woodcut(212, 128, 400)}`)}</g>`;
const sticker = (x, y, rot, inner) => `<g transform="translate(${x} ${y}) rotate(${rot})">${inner}</g>`;
const stickers = () => `${sticker(235, 225, -8, `<g filter="url(#die)">${sitting(-115, -150, 230)}</g>`)}${sticker(560, 215, 6, `<g filter="url(#die)">${standing(-150, -165, 300)}</g>`)}${sticker(225, 580, 4, `<g filter="url(#die)">${lounging(-170, -145, 340)}</g>`)}${sticker(585, 485, -5, `<g ${SHADOW}><rect x="-150" y="-48" width="300" height="96" rx="14" fill="${C.snow}"/><rect x="-142" y="-40" width="284" height="80" rx="9" fill="${C.red}"/></g>${word(0, 9, "LIL DRUMMER BOI", 23)}`)}${sticker(585, 650, 3, `<g filter="url(#die)">${drum(0, 0, 0.85)}</g>`)}`;
const keychain = () => `<g fill="none" stroke="${C.steel}" stroke-width="13" ${SHADOW}><circle cx="400" cy="165" r="72"/><path d="M400 237V292"/></g><g transform="translate(400 280) scale(1.75)">${tag(0, 0, ["LIL", "DRUMMER", "BOI"], 0).replace(/font-size="19"/g, 'font-size="14"')}</g><path d="M356 610h88l-14 34h-60z" fill="${C.ink}"/>`;
const tote = () => `<g ${SHADOW}><path d="M290 300Q290 90 400 90Q510 90 510 300" fill="none" stroke="${C.bone}" stroke-width="24"/><path d="M175 285H625L645 725H155Z" fill="${C.bone}"/><path d="M175 285H625L645 725H155Z" fill="url(#body)"/></g>${woodcut(275, 325, 250, "navy")}`;
const pennant = () => { const d = "M95 235L735 400L95 565Z"; return `<g ${SHADOW}><path d="${d}" fill="${C.red}"/><rect x="78" y="215" width="34" height="370" fill="${C.snow}"/></g>${clip(`<path d="${d}"/>`, sitting(122, 292, 170))}${word(465, 412, "LOUD DOG", 50)}`; };
const towel = () => `<g ${SHADOW}><rect x="165" y="90" width="470" height="620" fill="${C.snow}"/><rect x="165" y="90" width="470" height="620" fill="url(#body)"/><rect x="165" y="640" width="470" height="12" fill="${C.red}"/><rect x="165" y="662" width="470" height="12" fill="${C.red}"/></g>${woodcut(262, 118, 276, "crimson")}${word(400, 590, "SILENT NIGHT, LOUD DOG", 22, C.red)}`;
const incense = () => `<g ${SHADOW}><rect x="120" y="560" width="560" height="62" rx="31" fill="${C.gold}"/><path d="M230 565L560 235" stroke="${C.brown}" stroke-width="11"/><circle cx="562" cy="233" r="9" fill="#ff7a3c"/></g><path d="M562 222Q520 170 560 120Q600 80 565 40" fill="none" stroke="#8d8378" stroke-opacity=".55" stroke-width="9" filter="url(#soft)"/><g ${SHADOW}><rect x="130" y="180" width="200" height="300" fill="${C.deep}"/>${clip(`<rect x="142" y="192" width="176" height="200"/>`, fill("kings.jpg", 142, 192, 176, 200))}</g>${word(230, 430, "FRANKINCENSE", 16, C.gold)}${word(230, 458, "TWENTY STICKS", 13)}`;
const die = (x, y, rot, color, dot, face) => `<g transform="translate(${x} ${y}) rotate(${rot})"><g ${SHADOW}><rect x="-115" y="-115" width="230" height="230" rx="38" fill="${color}"/><rect x="-115" y="-115" width="230" height="230" rx="38" fill="url(#body)"/></g>${face ?? [[-55, -55], [55, -55], [0, 0], [-55, 55], [55, 55]].map(([a, b]) => `<circle cx="${a}" cy="${b}" r="19" fill="${dot}"/>`).join("")}</g>`;
const dice = () => `${die(270, 430, -12, C.snow, C.ink, sitting(-72, -98, 144))}${die(545, 370, 14, C.red, C.snow)}`;
const slipmat = () => `<g ${SHADOW}><circle cx="400" cy="400" r="300" fill="${C.night}"/>${clip(`<circle cx="400" cy="400" r="292"/>`, `<rect x="100" y="100" width="600" height="600" fill="#11285a"/>${fill("woodwide.jpg", -30, 100, 1070, 602)}`)}<circle cx="400" cy="400" r="11" fill="${C.snow}"/></g>`;
const cooler = () => `<g ${SHADOW}><rect x="280" y="120" width="240" height="70" rx="20" fill="${C.steel}"/><rect x="255" y="165" width="290" height="500" rx="34" fill="${C.pine}"/><rect x="255" y="165" width="290" height="500" rx="34" fill="url(#round)"/></g>${lounging(262, 300, 276)}${word(400, 262, "POOLSIDE", 34, C.snow)}${word(400, 610, "CHRISTMAS", 34, C.snow)}`;
const zine = () => `<g ${SHADOW}><rect x="180" y="95" width="440" height="610" fill="${C.bone}"/>${clip(`<rect x="200" y="115" width="400" height="410"/>`, fill("cloak.jpg", 200, 115, 400, 410))}<path d="M190 95V705" stroke="#000" stroke-opacity=".2" stroke-width="4"/></g>${word(400, 590, "WORDS", 50, C.ink)}${word(400, 640, "AND PICTURES", 28, C.ink)}`;
const mug = () => `<g ${SHADOW}><path d="M560 300H610Q690 300 690 400T610 505H556" fill="none" stroke="${C.snow}" stroke-width="36"/><path d="M190 205H570V560Q570 640 490 640H270Q190 640 190 560Z" fill="${C.snow}"/><path d="M190 205H570V560Q570 640 490 640H270Q190 640 190 560Z" fill="url(#round)"/><ellipse cx="380" cy="205" rx="190" ry="34" fill="#d9cdb9"/><ellipse cx="380" cy="210" rx="168" ry="24" fill="${C.brown}"/></g>${sitting(262, 265, 238)}`;
const leash = () => `<g ${SHADOW} fill="none"><path d="M190 240C90 340 180 470 330 430S560 250 640 340S600 610 420 590S200 560 230 660" stroke="${C.brown}" stroke-width="34" stroke-linecap="round"/><path d="M190 240C90 340 180 470 330 430S560 250 640 340S600 610 420 590S200 560 230 660" stroke="${C.gold}" stroke-width="3" stroke-dasharray="12 9"/><path d="M190 240Q230 130 290 180Q310 230 200 245" stroke="${C.brown}" stroke-width="28"/><circle cx="230" cy="690" r="26" stroke="${C.gold}" stroke-width="14"/></g><g transform="translate(560 95) scale(.8)">${tag(0, 0, ["WALKS"], 10)}</g>`;
const irregular = () => `${tee(C.bone)}<g transform="rotate(5 400 400)">${sitting(318, 262, 226)}</g><g transform="rotate(-14 400 180)"><rect x="265" y="560" width="270" height="70" fill="${C.red}"/>${word(400, 607, "IRREGULAR", 36)}</g>`;
const bundle = () => `<g transform="translate(265 190) scale(.68)">${tee(C.bone)}${sitting(290, 262, 220)}</g><g transform="translate(10 20) scale(.62)">${lp("church.jpg", C.red, "SILENT NIGHT, LOUD DOG")}</g>`;

/* ---------- the pictures: [backdrop, drawing] ---------- */
const DATES = [["NOV 26", "BROOKLYN"], ["NOV 27", "PHILADELPHIA"], ["DEC 2", "WASHINGTON DC"], ["DEC 4", "PITTSBURGH"], ["DEC 8", "CHICAGO"], ["DEC 11", "QUEENS"]];
const WARM = "#e3d5c0", COOL = "#c9d0d6", DARK = "#2a1c1b", ROSE = "#d8b3a6";
const ART = {
  "loud-dog-lp": [WARM, lp("church.jpg", C.red, "SILENT NIGHT, LOUD DOG", C.deep)],
  "loud-dog-lp-gold": [DARK, lp("kings.jpg", C.gold, "THREE KINGS EDITION", C.deep, C.gold)],
  "loud-dog-lp-black": [WARM, lp("silent.jpg", C.black, "SILENT NIGHT, LOUD DOG")],
  "loud-dog-cassette": [ROSE, cassette("rooftop.jpg")],
  "loud-dog-cd": [COOL, cd("holy.jpg")],
  "sleigh-riders-7": [COOL, `${vinyl(500, 400, 190, C.red, "sleigh.jpg")}${sleeve("sleigh.jpg", 110, 195, 410, "SLEIGH RIDERS ANTHEM", C.night)}`],
  "live-at-midnight": [DARK, `${vinyl(545, 440, 215, C.black, "cloak.jpg")}${vinyl(500, 370, 215, C.black, "cloak.jpg")}${sleeve("cloak.jpg", 70, 150, 480, "LIVE AT MIDNIGHT")}`],
  "first-noel-lp": [WARM, lp("woodcut.jpg", C.bone, "THE FIRST NOEL", C.night)],
  "dog-logo-tee": [ROSE, `${tee(C.bone)}${sitting(285, 262, 230)}`],
  "dog-logo-tee-back": [ROSE, `${tee(C.bone)}${lines(400, 320, 48, ["LIL", "DRUMMER", "BOI"], 44, C.red)}${word(400, 470, "QUEENS, NY", 20, C.ink)}`],
  "rooftop-tour-tee": [WARM, `${tee(C.black)}${standing(266, 255, 268)}${word(400, 610, "GO TELL IT", 34)}`],
  "rooftop-tour-tee-back": [WARM, `${tee(C.black)}${word(400, 285, "GO TELL IT", 34, C.gold)}${DATES.map(([d, c], i) => word(400, 335 + i * 46, `${d}  ${c}`, 21)).join("")}`],
  "woodcut-tee": [COOL, `${tee(C.night)}${woodcut(283, 245, 234)}`],
  "night-watch-long-sleeve": [WARM, `${longsleeve(C.black)}${pic("nightvision.png", 262, 270, 276, 224)}${word(400, 560, "I SEE YOU WHEN", 21, "#4fd07a")}${word(400, 590, "YOU'RE SLEEPING", 21, "#4fd07a")}`],
  "poolside-hoodie": [ROSE, `${hoodie(C.pine)}${lounging(265, 335, 270)}`],
  "loud-dog-crewneck": [WARM, `${crewneck(C.red)}${lines(400, 330, 62, ["SILENT", "NIGHT,", "LOUD", "DOG."], 56, C.snow)}`],
  "kids-snowman-tee": [ROSE, `<g transform="translate(400 420) scale(.8) translate(-400 -420)">${tee("#a9c6d8")}${snowman(262, 290, 276)}</g>`],
  "scarf-socks": [COOL, `${sock(165)}${sock(-105)}`],
  "drum-cap": [WARM, cap(C.bone, drum(400, 345, 0.62))],
  "dog-rope-hat": [COOL, cap(C.night, `<path d="M178 462Q400 422 622 462" fill="none" stroke="${C.snow}" stroke-width="9" stroke-dasharray="14 5"/>${clip(`<ellipse cx="400" cy="330" rx="88" ry="92"/>`, woodcut(312, 222, 178))}`)],
  "loud-dog-beanie": [COOL, beanie()],
  "paisley-bucket-hat": [ROSE, bucket()],
  "rooftop-poster": [WARM, poster("rooftop.jpg", "GO TELL IT", "SCREEN PRINT · NUMBERED OF 150", C.deep)],
  "christmas-in-july-poster": [COOL, poster("church.jpg", "CHRISTMAS IN JULY", "THE BROADWAY · BROOKLYN · JULY 24", C.night, C.gold)],
  "first-noel-riso": [ROSE, riso()],
  "enamel-pin-set": [COOL, pins()],
  "dog-patch": [WARM, patch()],
  "sticker-pack": [COOL, stickers()],
  "dog-tag-opener": [ROSE, keychain()],
  "woodcut-tote": [COOL, tote()],
  "felt-pennant": [WARM, pennant()],
  "woodcut-tea-towel": [COOL, towel()],
  "frankincense": [WARM, incense()],
  "pair-of-dice": [COOL, dice()],
  "first-noel-slipmat": [WARM, slipmat()],
  "poolside-can-cooler": [ROSE, cooler()],
  "words-and-pictures-zine": [DARK, zine()],
  "dog-mug": [ROSE, mug()],
  "dog-bandana": [ROSE, bandana()],
  "drum-strap-leash": [WARM, leash()],
  "loud-dog-bundle": [ROSE, bundle()],
  "christmas-in-july-brooklyn": [WARM, ticket("CHRISTMAS IN JULY", "JUL 24 2027 · DOORS 7PM", "rooftop.jpg")],
  "midnight-show-queens": [COOL, ticket("THE MIDNIGHT SHOW", "DEC 11 2027 · DOORS 9PM", "cloak.jpg", C.night)],
  "dog-logo-tee-irregular": [WARM, irregular()],
};

/* ---------- one sheet, one photograph, cut up ---------- */
const recolour = (id, hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); return `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feColorMatrix values="0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 1.5 1 0 0 -.72"/></filter>`; };
// "Dark ink" versions print the woodcut's dark areas instead of its cream ones, for pale cloth.
const inverse = (id, hex) => recolour(id, hex).replace("1.5 1 0 0 -.72", "-1.5 -1 0 0 1.55");
const DEFS = `<svg width="0" height="0" style="position:absolute"><defs>
<filter id="lift" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#1b0f0a" flood-opacity=".38"/></filter>
<filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="11"/></filter>
<filter id="die" x="-20%" y="-20%" width="140%" height="140%"><feMorphology in="SourceAlpha" operator="dilate" radius="8" result="fat"/><feFlood flood-color="#fffdf8"/><feComposite in2="fat" operator="in" result="edge"/><feDropShadow in="edge" dx="0" dy="5" stdDeviation="5" flood-color="#1b0f0a" flood-opacity=".35" result="card"/><feMerge><feMergeNode in="card"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
${recolour("cream", "#f3e3c4")}${inverse("navy", C.night)}${inverse("crimson", C.red)}
<linearGradient id="body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient>
<linearGradient id="round" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity=".22"/><stop offset=".3" stop-color="#fff" stop-opacity=".12"/><stop offset=".7" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".28"/></linearGradient>
<linearGradient id="sheen" x1="0" y1="0" x2="1" y2="1"><stop offset=".25" stop-color="#fff" stop-opacity="0"/><stop offset=".45" stop-color="#fff" stop-opacity=".28"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="rainbow" x1="0" y1="0" x2="1" y2="1"><stop offset=".2" stop-color="#ff9db0" stop-opacity=".35"/><stop offset=".5" stop-color="#9fd8ff" stop-opacity=".45"/><stop offset=".8" stop-color="#d9ff9f" stop-opacity=".35"/></linearGradient>
<radialGradient id="ball" cx=".35" cy=".3" r=".8"><stop offset=".4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></radialGradient>
</defs></svg>`;
const only = process.argv.slice(2);
const names = Object.keys(ART).filter((n) => !only.length || only.includes(n));
const COLS = 7, SIZE = 900, rows = Math.ceil(names.length / COLS);
const cell = (n) => { const [bg, inner] = ART[n]; return `<svg viewBox="0 0 800 800" width="${SIZE}" height="${SIZE}" style="display:block;background:radial-gradient(circle at 50% 42%, color-mix(in srgb, ${bg} 82%, white), ${bg} 70%)">${inner}</svg>`; };
const dir = mkdtempSync(join(tmpdir(), "sample-art-")), page = join(dir, "sheet.html"), shot = join(dir, "sheet.png");
writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>body{margin:0;display:grid;grid-template-columns:repeat(${COLS},${SIZE}px)}</style>${DEFS}${names.map(cell).join("")}`);
execFileSync(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files", "--force-device-scale-factor=1", `--user-data-dir=${join(dir, "profile")}`, "--virtual-time-budget=8000", `--window-size=${COLS * SIZE},${rows * SIZE}`, `--screenshot=${shot}`, pathToFileURL(page).href], { stdio: "ignore", timeout: 90000 });
mkdirSync("images", { recursive: true });
const split = names.length > 1 ? `split=${names.length}${names.map((_, i) => `[s${i}]`).join("")};` : "";
const graph = split + names.map((_, i) => `[${split ? `s${i}` : "0:v"}]crop=${SIZE}:${SIZE}:${(i % COLS) * SIZE}:${Math.floor(i / COLS) * SIZE}[o${i}]`).join(";");
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", shot, "-filter_complex", graph, ...names.flatMap((n, i) => ["-map", `[o${i}]`, "-q:v", "4", "-frames:v", "1", `images/${n}.jpg`])], { timeout: 90000 });
rmSync(dir, { recursive: true, force: true });
console.log(`made ${names.length} pictures into images/`);
