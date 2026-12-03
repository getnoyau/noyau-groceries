import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { INGREDIENTS } from "../lib/recipes.js";
import { addDays, applyGroceryOperation, compatible, money, RETAILERS } from "../lib/groceries.js";
import { parisInstant } from "../lib/grocery-calendar.js";
import { assetUrl, noyau } from "./bridge.js";
import { Icon } from "./icons.jsx";
import { locale, t, tCount } from "./i18n.js";
import { uid } from "./store.js";

export const storeName = (id) => RETAILERS.find((item) => item.id === id)?.name || id;
export const shortDate = (value) => value ? new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short" }) : "";
export const longDay = (value) => value ? new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" }) : "";

// The frame cannot open popups: every outside page goes through noyau:open, inside the click.
export const openExternal = (url) => noyau.open(url);
export function ExternalLink({ href, className, children, onError }) {
  return <a className={className} href={href} rel="noreferrer" onClick={(event) => { event.preventDefault(); openExternal(href).catch((error) => onError?.(error.message)); }}>{children}</a>;
}

// Package images resolve to object URLs through the parent (the frame has no network).
export function useAsset(path) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    if (!path) { setUrl(null); return undefined; }
    let alive = true;
    assetUrl(path).then((value) => { if (alive) setUrl(value); }, () => {});
    return () => { alive = false; };
  }, [path]);
  return url;
}

const packaged = (value) => typeof value === "string" && value.startsWith("assets/");
const inline = (value) => typeof value === "string" && /^(data:image\/|blob:)/.test(value);

export function RecipePhoto({ recipe, className = "", children }) {
  const ref = useRef(null); const [edge, setEdge] = useState(0);
  const cell = recipe.image?.cell ?? 0; const col = cell % 4; const row = Math.floor(cell / 4);
  const ownImage = inline(recipe.imageData) ? recipe.imageData : inline(recipe.imageUrl) ? recipe.imageUrl : null;
  const dish = useAsset(!ownImage && packaged(recipe.imageUrl) ? recipe.imageUrl : null);
  const generic = recipe.familyId !== "essentials" && !recipe.hasMatchedImage && !recipe.imageData;
  const atlas = useAsset(!ownImage && !generic && !recipe.imageUrl && recipe.image ? `assets/recipes/recipes-atlas-${recipe.image.atlas}.avif` : null);
  useEffect(() => {
    const measure = () => { if (ref.current) setEdge(Math.ceil(Math.max(ref.current.clientWidth, ref.current.clientHeight))); };
    measure(); const observer = new ResizeObserver(measure); observer.observe(ref.current); return () => observer.disconnect();
  }, []);
  const picture = ownImage || dish;
  return <div ref={ref} className={`gr-photo ${className}`} role="img" aria-label={t("{0} — illustration", recipe.title)}>
    {picture ? <img src={picture} alt="" className="gr-photo-imported" />
      : generic || (!atlas && !recipe.imageUrl && !recipe.image) ? <div className="gr-photo-ingredients" aria-hidden="true">{recipe.ingredients.filter(({ ingredientId }) => !["oil", "garlic", "onion", "herbs"].includes(ingredientId)).slice(0, 3).map(({ ingredientId }) => <span key={ingredientId}>{INGREDIENTS[ingredientId]?.icon}</span>)}</div>
        : atlas ? <div className="gr-photo-surface" style={{ width: edge || "100%", height: edge || "100%", backgroundImage: `url(${atlas})`, backgroundPosition: `${col * 100 / 3}% ${row * 100 / 3}%` }} /> : null}
    {children}
  </div>;
}

export function Modal({ title, subtitle, onClose, children, wide = false }) {
  const ref = useRef(null); const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement; const overflow = document.body.style.overflow; document.body.style.overflow = "hidden"; ref.current?.focus();
    const key = (event) => {
      // A confirmation on top owns the keyboard.
      if (document.querySelector(".ny-dialog-overlay")) return;
      if (event.key === "Escape") closeRef.current();
      if (event.key !== "Tab" || !ref.current) return;
      const items = [...ref.current.querySelectorAll("button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex='0']")].filter((item) => item.getClientRects().length);
      const first = items[0]; const last = items.at(-1);
      if (!first) { event.preventDefault(); ref.current.focus(); }
      else if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("keydown", key); document.body.style.overflow = overflow; previous?.focus?.(); };
  }, []);
  return createPortal(<div className="gr-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={`gr-modal ${wide ? "gr-modal-wide" : ""}`}>
      <header><div><small>{subtitle}</small><h2>{title}</h2></div><button className="gr-icon" onClick={onClose} aria-label={t("Fermer")}><Icon name="close" /></button></header>
      {children}
    </section>
  </div>, document.body);
}

export function RecipeCard({ recipe, state, onOpen, onFavorite, shared = 0, compact = false, basketAction = null }) {
  const favorite = state.preferences[recipe.id] === "favorite";
  return <article className={`gr-recipe ${compact ? "gr-recipe-compact" : ""}`}>
    <button className="gr-photo-button" onClick={() => onOpen(recipe.id)} aria-label={t("Voir {0}", recipe.title)}><RecipePhoto recipe={recipe}><span className="gr-recipe-tag">{recipe.vegan ? t(" Végétal") : recipe.vegetarian ? t(" Végé") : recipe.meat ? t("Viande") : recipe.category === "poisson" ? t(" Poisson") : t(" Fait maison")}</span></RecipePhoto></button>
    <button className={`gr-favorite ${favorite ? "selected" : ""}`} onClick={() => onFavorite(recipe.id)} aria-label={t("Favori : {0}", recipe.title)} aria-pressed={favorite}><Icon name="heart" size={18} /></button>
    <div className="gr-recipe-copy">
      <button onClick={() => onOpen(recipe.id)}><h3>{recipe.title}</h3><p>{recipe.subtitle}</p>{!compatible(recipe, state.settings) && <small className="gr-incompatible">{t("Ne correspond pas à vos contraintes alimentaires")}</small>}{shared > 0 && <small className="gr-shared-ingredients">♻ {tCount(shared, "{0} ingrédient en commun", "{0} ingrédients en commun")}</small>}</button>
      <footer><span><Icon name="clock" size={14} />{recipe.minutes} min</span><b>≈ {money(recipe.estimateCents / recipe.servings)}<small>{t("/pers.")}</small></b></footer>
      {basketAction && <button className={`gr-card-basket ${basketAction.active ? "active" : ""}`} onClick={basketAction.onClick}>{basketAction.icon && <Icon name={basketAction.icon} size={16} />}{basketAction.label}</button>}
    </div>
  </article>;
}

export function DealCard({ deal, needed, onError }) {
  const ingredient = INGREDIENTS[deal.ingredientId];
  return <ExternalLink className={`gr-deal ${needed ? "gr-deal-needed" : ""}`} href={deal.sourceUrl} onError={onError}>
    <span className="gr-deal-image">{inline(deal.imageData) ? <img src={deal.imageData} alt="" loading="lazy" /> : <i aria-hidden="true">{ingredient?.icon || "🛒"}</i>}{deal.percent > 0 && <em>-{deal.percent}%</em>}</span>
    <span className="gr-deal-copy"><b>{deal.label}</b><small>{deal.packaging}</small><strong>{money(deal.priceCents)}{deal.regularCents > deal.priceCents && <s>{money(deal.regularCents)}</s>}</strong>{deal.multiBuy && <small className="gr-deal-multi">{t("Par {0} : {1}", deal.multiBuy.quantity, money(deal.multiBuy.priceCents))}</small>}<small>{storeName(deal.storeId)} · {t("jusqu’au {0}", shortDate(deal.endsAt))}</small>{needed && <small className="gr-deal-flag">{t("Dans votre panier")}</small>}</span>
  </ExternalLink>;
}

export function SourceLines({ scan, network }) {
  const lines = [];
  const stores = scan?.bookStores || []; const open = stores.find((item) => item.source === "open-prices"); const leclerc = stores.find((item) => item.source === "catalogue"); const carrefour = stores.find((item) => item.source === "rayons");
  const countFor = (storeId) => (scan?.products || []).filter((item) => item.storeId === storeId && item.source === "open-prices").length;
  if (carrefour) lines.push(["carrefour", `${carrefour.ok ? t("{0} prix lus dans {1} rayons de carrefour.fr, prix nationaux.", carrefour.offers, carrefour.pages) : t("carrefour.fr refuse les lectures automatiques (HTTP {0}).", carrefour.httpStatus)} ${countFor("carrefour") ? t("{0} prix issus d’Open Prices.", countFor("carrefour")) : ""}`.trim()]);
  if (leclerc) lines.push(["leclerc", `${leclerc.ok ? t("{0} offres alimentaires lues dans {1} catalogues", leclerc.offers, leclerc.catalogues) : t("Catalogues illisibles pour le moment ({0})", leclerc.error)}. ${countFor("leclerc") ? t("{0} prix issus d’Open Prices.", countFor("leclerc")) : ""} ${t("leclercdrive.fr refuse les lectures automatiques (HTTP 403).")}`.trim()]);
  if (scan) lines.push(["picnic", t("Pas de page de prix publique : les prix Picnic ne se voient que dans l’application, connecté.")]);
  if (open && !open.ok) lines.push(["open", t("Open Prices indisponible ({0}) : derniers prix connus conservés.", open.error)]);
  return <>{!network && <p className="gr-fine">{t("Hors ligne : derniers prix connus.")}</p>}{lines.map(([id, text]) => <p className="gr-source-line" key={id}><b>{id === "open" ? "Open Prices" : storeName(id)}</b> {text}</p>)}</>;
}

// Stored values stay French (the server and other members read them); only the label is translated.
const ALLERGENS = ["gluten", "crustacés", "œuf", "poisson", "arachides", "soja", "lait", "fruits à coque", "céleri", "moutarde", "sésame", "sulfites", "lupin", "mollusques"];

export function Household({ state, dispatch, onClose, notify }) {
  const initial = useRef(structuredClone(state.settings));
  const [value, setValue] = useState({ ...state.settings, budget: String(state.settings.budgetCents / 100) });
  const [ingredientChoice, setIngredientChoice] = useState("");
  const set = (key, input) => setValue((old) => ({ ...old, [key]: input }));
  // Optional address: as soon as one field is filled, the server wants all three.
  const addressGiven = Boolean(value.address || value.postalCode || value.city);
  const submit = (event) => {
    event.preventDefault();
    const { budget, ...settings } = value;
    const normalized = { ...settings, people: Number(settings.people), budgetCents: Math.round(Number(budget) * 100), householdConfirmed: true };
    const changed = Object.fromEntries(Object.entries(normalized).filter(([key, input]) => JSON.stringify(input) !== JSON.stringify(initial.current[key])));
    if (!dispatch("settings", changed)) return;
    notify(t("Préférences enregistrées. Vérifiez toujours les étiquettes et traces d'allergènes."));
    onClose();
  };
  return <Modal title={t("À votre goût.")} subtitle={t("LE FOYER & LES ENVIES")} onClose={onClose}><form className="gr-form" onSubmit={submit}>
    <div className="gr-form-row"><label>{t("Personnes")}<input type="number" min="1" max="12" value={value.people} onChange={(event) => set("people", event.target.value)} required /></label><label>{t("Budget / période (€)")}<input type="number" min="0" step="1" value={value.budget} onChange={(event) => set("budget", event.target.value)} /></label></div>
    <label>{t("Adresse de départ")}<input value={value.address} onChange={(event) => set("address", event.target.value)} required={addressGiven} placeholder={t("Adresse personnelle, conservée dans votre profil")} maxLength={250} /></label>
    <div className="gr-form-row"><label>{t("Code postal")}<input value={value.postalCode} onChange={(event) => set("postalCode", event.target.value)} pattern="[0-9]{5}" required={addressGiven} /></label><label>{t("Ville")}<input value={value.city} onChange={(event) => set("city", event.target.value)} required={addressGiven} maxLength={100} /></label></div>
    <div className="gr-form-row"><label>{t("Alimentation")}<select value={value.diet} onChange={(event) => set("diet", event.target.value)}><option value="all">{t("Variée")}</option><option value="vegetarian">{t("Végétarienne")}</option><option value="vegan">{t("Végétale")}</option></select></label><label>{t("Repas à planifier")}<select value={value.meal} onChange={(event) => set("meal", event.target.value)}><option value="dinner">{t("Dîners")}</option><option value="lunch">{t("Déjeuners")}</option></select></label></div>
    <fieldset><legend>{t("Aliments que je n’aime pas")}</legend><p className="gr-fine">{t("Les recettes contenant ces ingrédients seront exclues des suggestions et du menu.")}</p>
      <label>{t("Ajouter un aliment")}<select value={ingredientChoice} onChange={(event) => { const id = event.target.value; if (id && !value.excludedIngredients.includes(id)) set("excludedIngredients", [...value.excludedIngredients, id]); setIngredientChoice(""); }}><option value="">{t("Choisir un aliment…")}</option>{Object.values(INGREDIENTS).filter((item) => !value.excludedIngredients.includes(item.id)).sort((a, b) => a.label.localeCompare(b.label, "fr")).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <div className="gr-pills">{value.excludedIngredients.map((id) => <button type="button" className="active" key={id} onClick={() => set("excludedIngredients", value.excludedIngredients.filter((item) => item !== id))} aria-label={t("Retirer {0}", INGREDIENTS[id]?.label)}>{INGREDIENTS[id]?.label} ×</button>)}</div>
    </fieldset>
    <label>{t("Horaire des rappels (Europe/Paris)")}<input type="time" value={value.remindAt} onChange={(event) => set("remindAt", event.target.value)} /></label>
    <fieldset><legend>{t("Allergènes à exclure")}</legend><div className="gr-pills">{ALLERGENS.map((allergen) => { const on = value.allergens.includes(allergen); return <button type="button" className={on ? "active" : ""} key={allergen} onClick={() => set("allergens", on ? value.allergens.filter((item) => item !== allergen) : [...value.allergens, allergen])}>{on ? "✓ " : ""}{t(allergen)}</button>; })}</div></fieldset>
    <p className="gr-fine">{t("Filtres fondés sur les ingrédients du catalogue ; les traces et compositions des marques doivent être vérifiées. Aucune allergie déclarée n'est pas une garantie d'absence.")}</p>
    <label className="gr-checkbox"><input type="checkbox" checked={value.householdConfirmed} onChange={(event) => set("householdConfirmed", event.target.checked)} required />{t("Je confirme le nombre de personnes et les contraintes ci-dessus.")}</label>
    <button className="gr-primary" type="submit">{t("Enregistrer mes préférences")}{" "}<Icon name="check" size={18} /></button>
  </form></Modal>;
}

export function StoreSettings({ state, dispatch, onClose, onError }) {
  return <Modal title={t("Mes enseignes")} subtitle={t("PAS DE FAUSSE CONNEXION")} onClose={onClose}>
    <p className="gr-fine">{t("Les liens ouvrent votre compte officiel. Prix et historique nécessitent un relevé/import ; Noyau ne dispose pas encore d'API partenaire pour lire ou créer vos commandes.")}</p>
    <div className="gr-store-settings">{state.stores.map((store) => <StoreForm key={store.id} store={store} retailer={RETAILERS.find((item) => item.id === store.id)} dispatch={dispatch} onError={onError} />)}</div>
  </Modal>;
}

function StoreForm({ store, retailer, dispatch, onError }) {
  const [value, setValue] = useState({ ...store, minimum: store.minimumCents === null ? "" : store.minimumCents / 100, fees: store.feesCents === null ? "" : store.feesCents / 100 });
  if (!retailer) return null;
  const submit = (event) => { event.preventDefault(); const { minimum, fees, ...settings } = value; dispatch("store", { ...settings, minimumCents: minimum === "" ? null : Math.round(Number(minimum) * 100), feesCents: fees === "" ? null : Math.round(Number(fees) * 100) }); };
  return <form className="gr-form gr-store-form" onSubmit={submit}>
    <h3><i className="gr-store-logo" style={{ background: retailer.color }}>{retailer.name.slice(0, 1)}</i>{retailer.name}<small>{retailer.mode === "delivery" ? t("Livraison") : t("Drive")}</small></h3>
    <ExternalLink href={retailer.locator} onError={onError}>{t("Choisir le point de retrait / tester mon adresse ↗")}</ExternalLink>
    <label>{t("Point de retrait / zone")}<input value={value.storeName} onChange={(event) => setValue({ ...value, storeName: event.target.value })} maxLength={150} /></label>
    <div className="gr-form-row"><label>{t("Minimum (€)")}<input type="number" min="0" step="0.01" value={value.minimum} onChange={(event) => setValue({ ...value, minimum: event.target.value })} /></label><label>{t("Frais totaux (€)")}<input type="number" min="0" step="0.01" value={value.fees} onChange={(event) => setValue({ ...value, fees: event.target.value })} /></label></div>
    {[["enabled", t("Comparer cette enseigne")], ["storeConfirmed", t("Ce magasin / cette adresse est éligible")], ["minimumConfirmed", t("Minimum et frais du créneau vérifiés")], ["loyalty", t("J'utilise la carte fidélité de cette enseigne")]].map(([key, label]) => <label className="gr-checkbox" key={key}><input type="checkbox" checked={value[key]} onChange={(event) => setValue({ ...value, [key]: event.target.checked })} />{label}</label>)}
    <p className="gr-fine">{retailer.note} <ExternalLink href={retailer.source} onError={onError}>{t("Conditions officielles ↗")}</ExternalLink></p>
    <button className="gr-secondary" type="submit">{t("Enregistrer")}{" "}{retailer.name}</button>
  </form>;
}

export function OfferForm({ state, dispatch, onClose, notify, candidate }) {
  const [value, setValue] = useState({ ingredientId: candidate?.ingredientId || (candidate ? "" : Object.keys(INGREDIENTS)[0]), storeId: candidate?.storeId || "carrefour", packQuantity: candidate?.packQuantity || (candidate ? "" : 500), price: candidate ? candidate.priceCents / 100 : "", discount: "0", loyalty: "0", sourceUrl: candidate?.sourceUrl || "", validUntil: "", loyaltyRequired: false, bundleQuantity: "", bundlePrice: "" });
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const set = (key, input) => setValue((old) => ({ ...old, [key]: input }));
  async function fetchPrice() {
    setBusy(true); setError("");
    try {
      const data = await noyau.request("/product-page", { method: "POST", body: { url: value.sourceUrl, storeId: value.storeId } });
      if (data?.products?.length !== 1) throw new Error(t("Plusieurs produits détectés : relevez le prix du bon produit manuellement."));
      set("price", data.products[0].priceCents / 100);
      notify(t("Prix public lu ; confirmez le magasin, le produit et le conditionnement."));
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const submit = (event) => {
    event.preventDefault();
    const offer = { id: uid(), ingredientId: value.ingredientId, storeId: value.storeId, packQuantity: Number(value.packQuantity), priceCents: Math.round(Number(value.price) * 100), instantDiscountCents: Math.round(Number(value.discount) * 100), loyaltyCents: Math.round(Number(value.loyalty) * 100), loyaltyRequired: value.loyaltyRequired, sourceUrl: value.sourceUrl, observedAt: candidate?.observedAt || new Date().toISOString(), provenance: candidate ? "public-page" : "manual", label: candidate?.label || "", validUntil: value.validUntil ? new Date(parisInstant(addDays(value.validUntil, 1), "00:00").getTime() - 1).toISOString() : null, ...(value.bundleQuantity ? { bundleQuantity: Number(value.bundleQuantity), bundlePriceCents: Math.round(Number(value.bundlePrice) * 100) } : {}) };
    if (!dispatch("offer", offer)) return;
    onClose();
  };
  return <Modal title={t("Un vrai prix, une vraie source.")} subtitle={t("RELEVÉ DE PRIX / PROMOTION")} onClose={onClose}><form className="gr-form" onSubmit={submit}>
    {candidate && <p className="gr-fine"><strong>{t("Relevé public :")}{" "}{candidate.label}</strong>{" "}{t("· vérifiez magasin, produit et conditionnement avant comparaison. Les remises fidélité et dates ne sont pas déduites automatiquement.")}</p>}
    <label>{t("Produit")}<select required value={value.ingredientId} onChange={(event) => set("ingredientId", event.target.value)}><option value="" disabled>{t("Choisir le produit correspondant")}</option>{Object.values(INGREDIENTS).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    <div className="gr-form-row"><label>{t("Enseigne")}<select value={value.storeId} onChange={(event) => set("storeId", event.target.value)}>{RETAILERS.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>{t("Quantité du paquet (")}{INGREDIENTS[value.ingredientId]?.unit || t("unité à confirmer")})<input type="number" min="0.1" step="0.1" required value={value.packQuantity} onChange={(event) => set("packQuantity", event.target.value)} /></label></div>
    <label>{t("URL officielle produit / catalogue")}<input type="url" required value={value.sourceUrl} onChange={(event) => set("sourceUrl", event.target.value)} placeholder="https://www.carrefour.fr/..." /></label>
    <button type="button" className="gr-secondary" disabled={busy || !value.sourceUrl} onClick={fetchPrice}>{busy ? t("Lecture de la page…") : t("Lire le prix public de cette page")}</button>
    {error && <p className="gr-error">{error}</p>}
    <div className="gr-form-row"><label>{t("Prix du paquet (€)")}<input type="number" required min="0" step="0.01" value={value.price} onChange={(event) => set("price", event.target.value)} /></label><label>{t("Remise immédiate / paquet (€)")}<input type="number" min="0" step="0.01" value={value.discount} onChange={(event) => set("discount", event.target.value)} /></label></div>
    <div className="gr-form-row"><label>{t("Cagnotte différée / paquet (€)")}<input type="number" min="0" step="0.01" value={value.loyalty} onChange={(event) => set("loyalty", event.target.value)} /></label><label>{t("Fin de la promotion")}<input type="date" value={value.validUntil} onChange={(event) => set("validUntil", event.target.value)} /></label></div>
    <div className="gr-form-row"><label>{t("Paquets par lot (facultatif)")}<input type="number" min="2" max="100" step="1" value={value.bundleQuantity} onChange={(event) => set("bundleQuantity", event.target.value)} /></label><label>{t("Prix final du lot (€)")}<input type="number" min="0" step="0.01" required={Boolean(value.bundleQuantity)} value={value.bundlePrice} onChange={(event) => set("bundlePrice", event.target.value)} /></label></div>
    <label className="gr-checkbox"><input type="checkbox" checked={value.loyaltyRequired} onChange={(event) => set("loyaltyRequired", event.target.checked)} />{t("Ce prix nécessite la carte fidélité")}</label>
    <p className="gr-fine">{t("Ne ressaisissez pas une remise déjà incluse dans le prix affiché. Coupons de panier non déduits automatiquement. Saisissez seulement les remises cumulables et applicables à votre compte. Les cagnottes ne sont jamais déduites du montant à payer aujourd'hui. Relevés valables")}{" "}{state.settings.priceMaxAgeHours}{" "}{t("h maximum.")}</p>
    <button className="gr-primary" type="submit">{t("Enregistrer ce relevé")}</button>
  </form></Modal>;
}

export function OrderImport({ state, dispatch, onClose, notify }) {
  const [text, setText] = useState(""); const [error, setError] = useState("");
  const submit = (event) => {
    event.preventDefault();
    try {
      const orders = new Map();
      for (const line of text.trim().split(/\r?\n/)) {
        const [date = "", storeId = "", name = "", quantity = "", price = ""] = line.split(";").map((part) => part.trim());
        if (date.toLowerCase() === "date") continue;
        const ingredient = Object.values(INGREDIENTS).find((item) => item.id === name || item.label.toLocaleLowerCase("fr") === name.toLocaleLowerCase("fr"));
        if (!ingredient) throw new Error(t("Produit à mapper : {0}", name));
        const id = `import-${storeId}-${date}`;
        const order = orders.get(id) || { id, storeId, date, lines: [] };
        order.lines.push({ ingredientId: ingredient.id, quantity: Number(quantity.replace(",", ".")), priceCents: Math.round(Number(price.replace(",", ".")) * 100) });
        orders.set(id, order);
      }
      if (!orders.size) throw new Error(t("Historique vide."));
      [...orders.values()].reduce((next, payload) => applyGroceryOperation(next, { type: "order", payload }), state);
      for (const order of orders.values()) dispatch("order", order);
      notify(tCount(orders.size, "{0} commande importée.", "{0} commandes importées."));
      onClose();
    } catch (err) { setError(err.message); }
  };
  return <Modal title={t("Vos habitudes, pas des suppositions.")} subtitle={t("IMPORTER UN HISTORIQUE")} onClose={onClose}>
    <p className="gr-fine">{t("Export ou relevé CSV : date;enseigne;produit;quantité;prix_ligne_euros. Produits par identifiant ou libellé du catalogue. Aucune lecture de compte sans connexion partenaire.")}</p>
    <form className="gr-form" onSubmit={submit}><textarea rows={9} value={text} onChange={(event) => setText(event.target.value)} placeholder={"date;enseigne;produit;quantité;prix_ligne_euros\n2026-10-20;carrefour;milk;1000;1,20"} required />{error && <p className="gr-error">{error}</p>}<button className="gr-primary" type="submit">{t("Importer et trouver mes habitudes")}</button></form>
  </Modal>;
}

export function PriceImport({ state, dispatch, onClose, notify }) {
  const [text, setText] = useState(""); const [error, setError] = useState("");
  const submit = (event) => {
    event.preventDefault();
    try {
      const offers = text.trim().split(/\r?\n/).filter(Boolean).filter((line) => !line.toLowerCase().startsWith("produit;")).map((line) => {
        const [ingredientId, storeId, quantity, price, sourceUrl, observedAt] = line.split(";").map((value) => value.trim());
        if (!quantity || !price || !sourceUrl || !observedAt) throw new Error(t("Ligne de prix incomplète."));
        return { id: uid(), ingredientId, storeId, packQuantity: Number(quantity.replace(",", ".")), priceCents: Math.round(Number(price.replace(",", ".")) * 100), sourceUrl, observedAt };
      });
      if (!offers.length || offers.length > 200) throw new Error(t("Importer entre 1 et 200 relevés à la fois."));
      offers.reduce((next, payload) => applyGroceryOperation(next, { type: "offer", payload }), state);
      for (const offer of offers) dispatch("offer", offer);
      notify(tCount(offers.length, "{0} relevé ajouté, sans inventer les conditions du magasin.", "{0} relevés ajoutés, sans inventer les conditions du magasin."));
      onClose();
    } catch (err) { setError(err.message); }
  };
  return <Modal title={t("Relevés de prix en une fois.")} subtitle={t("IMPORT CSV SOURCÉ, SANS CONNEXION FICTIVE")} onClose={onClose}>
    <p className="gr-fine">{t("Colonnes séparées par ; : produit;enseigne;quantité_paquet;prix_euros;url_officielle;date_relevé_ISO. Identifiants produits du catalogue ; ne pas importer un prix national comme un prix de votre magasin sans vérification.")}</p>
    <form className="gr-form" onSubmit={submit}>
      <input type="file" accept=".csv,.txt,text/csv" aria-label={t("Fichier de relevés")} onChange={async (event) => { const file = event.target.files?.[0]; if (file && file.size <= 500000) setText(await file.text()); else setError(t("Fichier trop volumineux (500 Ko maximum).")); }} />
      <textarea rows={9} maxLength={500000} value={text} onChange={(event) => setText(event.target.value)} required placeholder="rice;carrefour;1000;2,30;https://www.carrefour.fr/produit;2026-10-27T12:00:00Z" />
      {error && <p className="gr-error">{error}</p>}
      <button className="gr-primary" type="submit">{t("Vérifier et importer les relevés")}</button>
    </form>
  </Modal>;
}

export function CustomRecipeForm({ recipe, imported, dispatch, onQueue, onSaved, onClose, notify }) {
  const source = recipe || imported;
  const [stage, setStage] = useState(source ? "edit" : "url");
  const [inferredSteps] = useState(source?.inferredSteps === true);
  const [inferredQuantities] = useState(source?.inferredQuantities === true);
  const [rawIngredients] = useState(imported?.rawIngredients || []); const [error, setError] = useState("");
  const [value, setValue] = useState(() => recipe ? { title: recipe.title, subtitle: recipe.subtitle, minutes: recipe.minutes, servings: recipe.servings, sourceUrl: recipe.sourceUrl || "", imageData: recipe.imageData || "", steps: recipe.steps.join("\n"), vegetarian: recipe.vegetarian, vegan: recipe.vegan, ingredients: recipe.ingredients.map((item) => ({ ...item })) }
    : imported ? { title: imported.title, subtitle: imported.subtitle || "", minutes: imported.minutes, servings: imported.servings, sourceUrl: imported.sourceUrl || "", imageData: imported.imageData || "", steps: (imported.steps || []).join("\n"), vegetarian: false, vegan: false, ingredients: imported.ingredients || [] }
      : { title: "", subtitle: "", minutes: 30, servings: 2, sourceUrl: "", imageData: "", steps: "", vegetarian: false, vegan: false, ingredients: [{ ingredientId: "tomato", quantity: 200 }] });
  const set = (key, next) => setValue((current) => ({ ...current, [key]: next }));
  const update = (index, patch) => set("ingredients", value.ingredients.map((item, i) => i === index ? { ...item, ...patch } : item));
  if (stage === "url") return <Modal title={t("Importer une recette")} subtitle={t("UN LIEN, VOTRE RECETTE")} onClose={onClose}><form className="gr-form" onSubmit={(event) => { event.preventDefault(); onQueue(value.sourceUrl); onClose(); }}>
    <p className="gr-fine">{t("Collez un lien de recette, YouTube, TikTok ou Instagram. Vous pourrez vérifier et modifier le résultat.")}</p>
    <label>{t("Lien de la recette")}<input type="url" value={value.sourceUrl} onChange={(event) => set("sourceUrl", event.target.value)} placeholder="https://…" required autoFocus /></label>
    {error && <p className="gr-error" role="alert">{error}</p>}
    <button type="submit" className="gr-primary">{t("Importer la recette")}</button>
    <button type="button" className="gr-link" onClick={() => { setError(""); setStage("edit"); }}>{t("Créer sans lien")}</button>
  </form></Modal>;
  const submit = (event) => {
    event.preventDefault(); setError("");
    if (!value.ingredients.length) { setError(t("Ajoutez au moins un ingrédient avant d’enregistrer.")); return; }
    const payload = { ...value, inferredSteps, inferredQuantities, id: recipe?.id || `custom-${uid()}`, minutes: Number(value.minutes), servings: Number(value.servings), ingredients: value.ingredients.map((item) => ({ ...item, quantity: Number(item.quantity) })), steps: value.steps.split(/\n+/).map((step) => step.trim()).filter(Boolean) };
    if (!dispatch("custom-recipe", payload, { onError: setError })) return;
    notify(recipe ? t("Recette enregistrée et disponible hors ligne.") : t("Recette enregistrée dans Mes favoris."));
    onSaved?.(); onClose();
  };
  return <Modal title={t("Ma recette")} subtitle={t("CRÉER UN PLAT PERSONNEL")} onClose={onClose} wide><form className="gr-form" onSubmit={submit}>
    <label>{t("Nom de la recette")}<input value={value.title} onChange={(event) => set("title", event.target.value)} maxLength={120} required /></label>
    <label>{t("Description")}<input value={value.subtitle} onChange={(event) => set("subtitle", event.target.value)} maxLength={180} /></label>
    <div className="gr-form-row"><label>{t("Temps (minutes)")}<input type="number" min="1" max="1440" value={value.minutes} onChange={(event) => set("minutes", event.target.value)} required /></label><label>{t("Portions")}<input type="number" min="1" max="12" value={value.servings} onChange={(event) => set("servings", event.target.value)} required /></label></div>
    <label>{t("Lien HTTPS de la recette (facultatif)")}<input type="url" value={value.sourceUrl} onChange={(event) => set("sourceUrl", event.target.value)} placeholder="https://…" /></label>
    {inline(value.imageData) && <img className="gr-import-preview" src={value.imageData} alt={t("Image importée de la source")} />}
    {inferredQuantities && <p className="gr-fine" role="status">{t("Certaines quantités sont estimées par IA : vérifiez-les avant enregistrement.")}</p>}
    {rawIngredients.length > 0 && <div className="gr-imported-ingredients"><strong>{t("Ingrédients trouvés dans la recette source")}</strong><ul>{rawIngredients.map((line, index) => <li key={index}>{line}</li>)}</ul><p className="gr-fine">{t("Les ingrédients reconnus sont préremplis ; complétez ou corrigez ceux qui manquent.")}</p></div>}
    <fieldset><legend>{t("Ingrédients")}</legend>
      {value.ingredients.map((item, index) => <div className="gr-custom-ingredient" key={index}>
        <select aria-label={t("Ingrédient {0}", index + 1)} value={item.ingredientId} onChange={(event) => update(index, { ingredientId: event.target.value })}>{Object.values(INGREDIENTS).map((ingredient) => <option key={ingredient.id} value={ingredient.id}>{ingredient.label}</option>)}</select>
        <input aria-label={t("Quantité {0}", index + 1)} type="number" min="0.01" max="100000" step="any" value={item.quantity} onChange={(event) => update(index, { quantity: event.target.value })} required />
        <span>{INGREDIENTS[item.ingredientId]?.unit}</span>
        <button type="button" className="gr-icon" disabled={value.ingredients.length === 1} onClick={() => set("ingredients", value.ingredients.filter((_, i) => i !== index))} aria-label={t("Retirer ingrédient {0}", index + 1)}>×</button>
      </div>)}
      <button type="button" className="gr-secondary" onClick={() => { const next = Object.keys(INGREDIENTS).find((id) => !value.ingredients.some((item) => item.ingredientId === id)); if (next) set("ingredients", [...value.ingredients, { ingredientId: next, quantity: INGREDIENTS[next].referenceQuantity }]); }}>{t("＋ Ingrédient")}</button>
    </fieldset>
    {inferredSteps && <p className="gr-fine" role="status">{t("Étapes proposées par IA à partir des ingrédients : vérifiez-les avant de cuisiner.")}</p>}
    <label>{t("Étapes (une par ligne)")}<textarea value={value.steps} onChange={(event) => set("steps", event.target.value)} rows={5} required /></label>
    <label>{t("Type de recette")}<select value={value.vegan ? "vegan" : value.vegetarian ? "vegetarian" : "unspecified"} onChange={(event) => setValue((old) => ({ ...old, vegetarian: event.target.value !== "unspecified", vegan: event.target.value === "vegan" }))}><option value="unspecified">{t("Non précisé")}</option><option value="vegetarian">{t("Végétarienne")}</option><option value="vegan">{t("Végétalienne (sans produit animal)")}</option></select></label>
    <p className="gr-fine">{t("Allergènes et traces à vérifier : une recette personnelle n’est pas considérée sûre pour une allergie déclarée.")}</p>
    {error && <p className="gr-error" role="alert">{error}</p>}
    <button className="gr-primary" type="submit">{t("Enregistrer ma recette")}</button>
  </form></Modal>;
}

export function ImportQueuePanel({ items, queue, onReview, onError }) {
  if (!items.length) return null;
  const label = (item) => { if (item.title) return item.title; try { const url = new URL(item.url); return url.hostname + url.pathname; } catch { return item.url; } };
  const status = (item) => item.status === "submitting" ? t("Envoi au serveur…") : item.status === "queued" ? t("Dans la file") : item.status === "loading" ? t("Import en cours…") : item.status === "ready" ? t("Prête à vérifier") : item.error;
  return <aside className="gr-import-queue" aria-label={t("Imports de recettes")}>
    <header><strong>{t("Imports de recettes")}</strong><small>{t("Continue même si vous changez d’application")}</small></header>
    <div className="gr-import-queue-list">{items.map((item) => <div className="gr-import-job" key={item.id}>
      <div><b>{label(item)}</b><small>{status(item)}</small></div>
      {(item.status === "loading" || item.status === "submitting") && <span className="gr-import-spinner" aria-label={t("Import en cours…")} />}
      {item.status === "ready" && <button className="gr-secondary" onClick={async () => { try { onReview(item, await queue.result(item.id)); } catch (error) { onError(error.message); } }}>{t("Vérifier")}</button>}
      {item.status === "error" && <button className="gr-secondary" onClick={() => queue.retry(item.id).catch((error) => onError(error.message))}>{t("Réessayer")}</button>}
      <button className="gr-icon" onClick={() => queue.remove(item.id).catch((error) => onError(error.message))} aria-label={t("Retirer cet import")}><Icon name="close" size={16} /></button>
    </div>)}</div>
  </aside>;
}
