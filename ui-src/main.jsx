import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { INGREDIENTS, RECIPES, RECIPE_FAMILIES } from "../lib/recipes.js";
import { addDays, allRecipes, compareBaskets, compatible, dateParis, firstFreeMenuDate, frequentProducts, money, recipeFor, RETAILERS, selectedIngredientIds, sharedIngredientCount, shoppingList, shoppingText, suggestions, visibleMenuSlots } from "../lib/groceries.js";
import { recipeMatches } from "../lib/recipe-discovery.js";
import { comparePublicBasket, dailyDeals } from "../lib/grocery-public-prices.js";
import { menuCalendar, parisInstant } from "../lib/grocery-calendar.js";
import { applyContext, noyau, onContext } from "./bridge.js";
import { locale, setLanguage, t, tCount, tPlural } from "./i18n.js";
import { Icon } from "./icons.jsx";
import { SwipeRow } from "./swipe-row.jsx";
import { DialogHost, noyauConfirm } from "./dialogs.jsx";
import { RecipeImportQueue } from "./import-queue.js";
import { uid, useGroceries } from "./store.js";
import { CustomRecipeForm, DealCard, ExternalLink, Household, ImportQueuePanel, longDay, Modal, OfferForm, openExternal, OrderImport, PriceImport, RecipeCard, RecipePhoto, SourceLines, StoreSettings, storeName } from "./components.jsx";
import "./styles.css";

const SHARE_TEXT_MAX = 10_000;
const REMINDERS_MAX = 28;
const clip = (text, max) => text.length > max ? `${text.slice(0, max - 1)}…` : text;

// Store prices and deals: kept in memory for the page's lifetime, refreshed while online.
let scanCache = null;
function useCatalogues(online) {
  const [scan, setScan] = useState(scanCache);
  useEffect(() => {
    if (!online) return undefined;
    let stopped = false; let timer;
    const read = async () => {
      try {
        const result = await noyau.request("/catalogues");
        if (stopped) return;
        scanCache = result; setScan(result);
        timer = setTimeout(read, result?.running ? 5000 : 3600_000);
      } catch { if (!stopped) timer = setTimeout(read, 60_000); }
    };
    read();
    return () => { stopped = true; clearTimeout(timer); };
  }, [online]);
  return scan;
}

// Who shares this list: only the owner may change the household.
function useHousehold(online) {
  const [household, setHousehold] = useState(null);
  const load = useCallback(() => noyau.request("/household").then(setHousehold, () => {}), []);
  useEffect(() => { if (online) void load(); }, [online, load]);
  return [household, setHousehold];
}

// One local reminder per menu day at the chosen time (Europe/Paris); an empty list clears them.
function menuReminders(state) {
  if (!state.settings.reminders) return [];
  const reminders = []; const now = Date.now(); const today = dateParis();
  for (let index = 0; index < state.settings.days && reminders.length < REMINDERS_MAX; index++) {
    const date = addDays(today, index);
    const at = parisInstant(date, state.settings.remindAt || "18:00");
    if (!(at.getTime() > now)) continue;
    const slot = state.plan.find((item) => item.date === date && item.status === "accepted");
    const title = state.settings.meal === "lunch" ? t("Une bonne idée pour déjeuner ?") : t("On cuisine quoi ce soir ?");
    const body = slot ? `${recipeFor(state, slot.recipeId)?.title || t("Repas choisi")} · ${tCount(slot.portions, "{0} portion", "{0} portions")}` : t("Votre sélection du jour vous attend ; choisissez un plat ou préparez le prochain menu.");
    reminders.push({ id: `menu-${date}`, title: clip(title, 80), body: clip(body, 240), at: at.toISOString(), view: "groceries" });
  }
  return reminders;
}

function GroceriesView({ context }) {
  const online = context.online !== false;
  const profileId = context.profileId || "local";
  const [toast, setToast] = useState("");
  const { view, syncError, dispatch, pull, discard } = useGroceries({ online, onError: setToast });
  const catalogueScan = useCatalogues(online);
  const [household, setHousehold] = useHousehold(online);
  const [tab, setTab] = useState("discover"); const [filter, setFilter] = useState("all"); const [family, setFamily] = useState("all"); const [visibleCount, setVisibleCount] = useState(48); const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null); const [detailError, setDetailError] = useState(""); const [ingredientDetail, setIngredientDetail] = useState(null);
  const [editingRecipe, setEditingRecipe] = useState(null); const [importToReview, setImportToReview] = useState(null); const [importItems, setImportItems] = useState([]);
  const [modal, setModal] = useState(null); const [checkout, setCheckout] = useState(null); const [offerCandidate, setOfferCandidate] = useState(null); const [busy, setBusy] = useState(false); const [extra, setExtra] = useState("milk"); const [historyOpen, setHistoryOpen] = useState(null);
  const importQueue = useMemo(() => new RecipeImportQueue(), []);
  useEffect(() => importQueue.subscribe(setImportItems), [importQueue]);
  useEffect(() => { setVisibleCount(48); }, [search, filter, family]);
  useEffect(() => { setDetailError(""); }, [selected]);
  useEffect(() => { if (!toast) return undefined; const timer = setTimeout(() => setToast(""), 6000); return () => clearTimeout(timer); }, [toast]);
  const state = view?.state;
  // Reminders follow the menu; Noyau keeps them on the phone (or ignores them where it cannot).
  useEffect(() => {
    if (!state) return undefined;
    const timer = setTimeout(() => noyau.reminders(menuReminders(state)).catch(() => {}), 350);
    return () => clearTimeout(timer);
  }, [JSON.stringify(state?.plan), state?.settings.reminders, state?.settings.remindAt, state?.settings.meal, state?.settings.days, context.language]);

  if (!state) return <div className="gr-loading">{t("Préparons de bonnes choses…")}</div>;
  const pending = view.pending; const invalid = view.invalid[0];
  const menuSlots = visibleMenuSlots(state); const daily = suggestions(state); const sharedIds = selectedIngredientIds(state); const accepted = state.plan.filter((slot) => slot.status === "accepted"); const list = shoppingList(state); const comparison = compareBaskets(state); const estimate = list.reduce((sum, line) => sum + line.estimateCents, 0); const frequent = frequentProducts(state);
  const visibleList = list.filter((line) => !line.removed); const removedList = list.filter((line) => line.removed);
  const publicBasket = comparePublicBasket(visibleList, catalogueScan?.products);
  const neededIds = new Set(visibleList.filter((line) => line.needed > 0).map((line) => line.ingredientId));
  const deals = catalogueScan?.deals || []; const todayDeals = dailyDeals(deals, { date: dateParis(), neededIds });
  const scanDate = catalogueScan?.bookUpdatedAt || catalogueScan?.completedAt;
  const fail = (error) => setToast(error?.message || String(error));
  const inBasket = (id) => accepted.some((slot) => slot.recipeId === id);
  const basketActionFor = (id) => inBasket(id) ? { icon: "close", label: t("Retirer du panier"), active: true, onClick: () => accepted.filter((slot) => slot.recipeId === id).forEach((slot) => dispatch("slot", { id: slot.id, status: "rejected" })) } : { icon: "cart", label: t("Ajouter au panier"), onClick: () => chooseRecipe(id) };
  const addMeal = (id, approvals = [], showError = setToast) => {
    const date = firstFreeMenuDate(state); const free = state.plan.find((item) => item.date === date && item.status !== "accepted" && item.status !== "shopped");
    return free ? dispatch("slot", { id: free.id, recipeId: id, status: "accepted", approvedExcludedIngredients: approvals }, { onError: showError }) : dispatch("slot-add", { id: `manual-${uid()}`, date, meal: state.settings.meal, portions: state.settings.people, recipeId: id, approvedExcludedIngredients: approvals }, { onError: showError });
  };
  const knownIds = new Set(daily.map((item) => item.id));
  const personalSearch = search.trim() || family === "personal" ? (state.customRecipes || []).filter((item) => !knownIds.has(item.id) && state.preferences[item.id] !== "disliked") : [];
  const catalog = [...daily, ...personalSearch].filter((recipe) => recipeMatches(recipe, { search, filter, family, preferences: state.preferences }));
  const recipe = selected ? recipeFor(state, selected) : null;
  const changeRecipe = (direction) => { const choices = catalog.length ? catalog : daily.length ? daily : RECIPES; const index = choices.findIndex((item) => item.id === selected); setSelected(choices[index < 0 ? direction > 0 ? 0 : choices.length - 1 : (index + direction + choices.length) % choices.length].id); };
  const favorite = (id) => dispatch("preference", { recipeId: id, value: state.preferences[id] === "favorite" ? "neutral" : "favorite" });
  const chooseRecipe = async (id) => {
    if (!state.settings.householdConfirmed) { setSelected(null); setModal("household"); return; }
    const chosen = recipeFor(state, id); if (!chosen) return;
    const approvals = chosen.ingredients.filter(({ ingredientId }) => state.settings.excludedIngredients.includes(ingredientId)).map(({ ingredientId }) => ingredientId);
    const showError = (message) => { if (selected) setDetailError(message); else setToast(message); };
    if (!compatible(chosen, state.settings, approvals)) { showError(t("Cette recette ne respecte pas votre régime ou vos allergènes.")); return; }
    if (approvals.length && !(await noyauConfirm(t("Cette recette contient des aliments que vous avez exclus : {0}. L’ajouter quand même, pour ce repas uniquement ?", approvals.map((item) => INGREDIENTS[item].label).join(", ")), { confirmLabel: t("Ajouter quand même") }))) return;
    if (!addMeal(id, approvals, showError)) return;
    setDetailError(""); setSelected(null); setToast(t("Plat ajouté à votre menu et à la liste de courses."));
  };
  const replace = (slot) => { const used = new Set(state.plan.map((item) => item.recipeId)); const alternative = daily.find((item) => !used.has(item.id)) || daily.find((item) => item.id !== slot.recipeId); if (alternative) dispatch("slot", { id: slot.id, recipeId: alternative.id, status: "accepted" }); };
  async function prepareCheckout() {
    setBusy(true);
    try { if (pending || !online) throw new Error(t("Synchronisez le panier avant de préparer le transfert.")); setCheckout(await noyau.request("/checkout", { method: "POST", body: {} })); }
    catch (error) { fail(error); } finally { setBusy(false); }
  }
  const shareList = (text) => noyau.shareText(clip(text, SHARE_TEXT_MAX), t("Liste de courses")).then(() => setToast(t("Liste partagée ou copiée.")), fail);
  const exportCalendar = () => noyau.download(menuCalendar(state, new Date(), profileId), "menus-noyau.ics", "text/calendar").then(() => setToast(t("Calendrier des repas téléchargé.")), fail);
  const enableReminders = async () => {
    const next = dispatch("settings", { reminders: true });
    if (!next) return;
    const reminders = menuReminders(next);
    try { await noyau.reminders(reminders); setToast(tCount(reminders.length, "{0} rappel local programmé.", "{0} rappels locaux programmés.")); }
    catch (error) { fail(error); }
  };
  async function shareHousehold() {
    try {
      const sharing = await noyau.share({ title: t("Courses"), kindLabel: t("Foyer"), sharing: { mode: "users", users: (household?.members || []).map((id) => ({ id, access: "write" })) } });
      if (!sharing) return;
      setHousehold(await noyau.request("/share", { method: "POST", body: { sharing } }));
      setToast(t("Foyer mis à jour : la liste est partagée avec les comptes choisis."));
      void pull();
    } catch (error) { fail(error); }
  }
  const syncLabel = invalid ? t("Action à corriger") : pending ? tCount(pending, "{0} changement à synchroniser", "{0} changements à synchroniser") : online ? t("À jour · synchronisé") : t("Disponible hors ligne");
  const dateTime = (value) => new Date(value).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" });

  return <div className="groceries-app">
    <div className="gr-heading"><h1>{t("Moins de courses.")}{" "}<em>{t("Plus de bonnes choses.")}</em></h1><div className="gr-heading-tools">
      <button className={`gr-sync ${online && !pending && !invalid ? "online" : ""} ${pending ? "pending" : ""}`} onClick={() => void pull()} title={t("Synchroniser maintenant")}><Icon name="wifi" size={14} />{syncLabel}</button>
      {household?.owner && <button className="gr-secondary gr-share-household" disabled={!online} onClick={shareHousehold}><Icon name="users" size={16} />{t("Partager le foyer")}{household.members.length > 0 && <small>{household.members.length + 1}</small>}</button>}
      <button className="gr-personal" onClick={() => setModal("household")}><span><Icon name="heart" /></span><div><b>{state.settings.people} {tPlural(state.settings.people, "personne", "personnes")}</b><small>{state.settings.city || t("Mon foyer")}</small></div><Icon name="settings" size={18} /></button>
    </div></div>
    {household && !household.owner && <p className="gr-fine gr-household-note">{t("Liste partagée par un autre compte du foyer.")}</p>}
    {syncError && <div className="gr-alert" role="alert">{syncError === "auth" ? t("Courses ne peut pas synchroniser : reconnectez-vous à votre profil.") : t("Courses ne peut pas synchroniser : vérifiez la connexion au serveur.")} {t("Les données affichées peuvent être anciennes.")}</div>}
    {invalid && <div className="gr-alert" role="alert"><b>{t("Une action en attente a été refusée.")}</b> {invalid.error}<div><button onClick={async () => { if (!(await noyauConfirm(t("Retirer seulement cette action en attente ? Les autres changements restent conservés."), { tone: "danger", confirmLabel: t("Retirer") }))) return; discard(invalid.id).catch(fail); }}>{t("Retirer cette action et synchroniser")}</button></div></div>}
    <nav className="gr-tabs" aria-label={t("Courses")}>
      <button className={tab === "discover" ? "active" : ""} onClick={() => setTab("discover")}><Icon name="book" />{t("À cuisiner")}</button>
      <button className={tab === "likes" ? "active" : ""} onClick={() => setTab("likes")}><Icon name="heart" />{t("Mes favoris")}</button>
      <button className={tab === "week" ? "active" : ""} onClick={() => setTab("week")}><Icon name="calendar" />{t("Mon menu")}{" "}<small>{accepted.length}/{state.settings.days}</small></button>
      <button className={tab === "basket" ? "active" : ""} onClick={() => setTab("basket")}><Icon name="cart" />{t("Mon panier")}{" "}<small>{list.filter((line) => line.needed > 0).length}</small></button>
      <button className={tab === "deals" ? "active" : ""} onClick={() => setTab("deals")}><Icon name="tag" />{t("Bons plans")}</button>
      <button className={tab === "history" ? "active" : ""} onClick={() => setTab("history")}><Icon name="history" />{t("Mes semaines")}{" "}<small>{(state.shoppingHistory || []).length}</small></button>
    </nav>

    {tab === "discover" && <>
      {!state.settings.householdConfirmed && <button className="gr-onboarding" onClick={() => setModal("household")}><span><Icon name="book" /></span><div><b>{t("Commençons par ce que vous aimez.")}</b><small>{t("Personnes, budget et allergies à confirmer avant de valider un menu.")}</small></div><Icon name="arrow" /></button>}
      {todayDeals.length > 0 && <section className="gr-daily-deals" aria-label={t("La sélection du jour")}><header><div><p className="gr-eyebrow">{t("VRAIES PROMOS, VRAIS PRIX")}</p><h2>{t("La sélection du jour")}</h2></div><button className="gr-link" onClick={() => setTab("deals")}>{t("Tous les bons plans ({0})", deals.length)}{" "}<Icon name="arrow" size={15} /></button></header><div className="gr-deal-strip">{todayDeals.map((deal) => <DealCard key={deal.id} deal={deal} needed={neededIds.has(deal.ingredientId)} onError={setToast} />)}</div></section>}
      <section className="gr-section-head"><div><p className="gr-eyebrow">{t("INSPIRATION SANS ROUTINE")}</p><h2>{t("Qu'est-ce qui vous ferait plaisir ?")}</h2>{sharedIds.size > 0 && <p className="gr-fine">{t("D’abord les plats avec le plus d’ingrédients communs à vos repas choisis.")}</p>}</div><div className="gr-head-tools"><button className="gr-secondary" onClick={() => { setEditingRecipe(null); setImportToReview(null); setModal("custom-recipe"); }}>{t("＋ Ajouter ma recette")}</button><label className="gr-search"><Icon name="search" size={18} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("Un plat, une envie…")} aria-label={t("Chercher une recette")} /></label></div></section>
      <div className="gr-filters">{[["all", "", t("Tout découvrir")], ["meat", "", t("Avec viande")], ["quick", "", t("25 min ou moins")], ["vegetarian", "", t("Végétarien")], ["vegan", "", t("100 % végétal")], ["budget", "", t("Petit budget")], ["favorites", "♡", t("Mes favoris")]].map(([id, icon, label]) => <button key={id} className={filter === id ? "active" : ""} onClick={() => setFilter(id)}>{icon ? `${icon} ` : ""}{label}</button>)}</div>
      <div className="gr-catalog-bar"><label><span>{t("Explorer par famille")}</span><select aria-label={t("Famille de recettes")} value={family} onChange={(event) => setFamily(event.target.value)}><option value="all">{t("Toutes les familles")}</option><option value="essentials">{t("Les incontournables")}</option><option value="personal">{t("Mes recettes")}</option>{RECIPE_FAMILIES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label><p aria-live="polite"><b>{catalog.length}</b>{" "}{tPlural(catalog.length, "idée pour vous", "idées pour vous")}{" "}<small>{t("sur {0} recettes", RECIPES.length + (state.customRecipes || []).length)}</small></p></div>
      <div className="gr-recipe-grid">{catalog.slice(0, visibleCount).map((item) => <RecipeCard key={item.id} recipe={item} state={state} onOpen={setSelected} onFavorite={favorite} shared={sharedIngredientCount(item, sharedIds)} basketAction={basketActionFor(item.id)} />)}</div>
      {!catalog.length && <div className="gr-empty"><h3>{t("Aucune recette dans cette sélection.")}</h3><p>{t("Changez de filtre ou vos exclusions ; rien n'est ajouté sans votre accord.")}</p><button className="gr-secondary" onClick={() => { setFilter("all"); setFamily("all"); setSearch(""); }}>{t("Revoir le catalogue")}</button></div>}
      {catalog.length > visibleCount && <div className="gr-catalog-more"><button className="gr-primary" onClick={() => setVisibleCount((count) => count + 48)}>{t("Encore des idées")}{" "}<Icon name="plus" size={18} /></button><small>{Math.min(visibleCount, catalog.length)}{" "}{t("recettes affichées sur")}{" "}{catalog.length}{" "}{t("· la recherche explore tout le catalogue")}</small></div>}
      <p className="gr-fine gr-disclaimer">{RECIPES.length}{" "}{t("recettes · illustrations indicatives, coûts par portion = repères d'ingrédients, pas devis magasin.")}</p>
    </>}

    {tab === "week" && <>
      <section className="gr-section-head"><div><p className="gr-eyebrow">{t("ON S'ORGANISE SANS S'ENFERMER")}</p><h2>{t("Votre menu, vos envies.")}</h2></div></section>
      <div className="gr-menu-grid">{menuSlots.map((slot) => { const item = recipeFor(state, slot.recipeId); if (!item) return null; return <article className={`gr-menu-card ${slot.status}`} key={slot.id}>
        <header><b>{new Intl.DateTimeFormat(locale(), { weekday: "long", day: "numeric", month: "short" }).format(new Date(`${slot.date}T12:00:00`))}</b><span>{slot.status === "shopped" ? t("✓ Courses faites") : t("✓ Au menu")}</span></header>
        <button className="gr-photo-button" onClick={() => setSelected(item.id)}><RecipePhoto recipe={item} /></button>
        <h3>{item.title}</h3><p>{item.minutes}{" "}{t("min ·")}{" "}{tCount(slot.portions, "{0} portion", "{0} portions")}</p>
        <footer>{slot.status !== "shopped" && <button className="gr-secondary" onClick={() => replace(slot)} aria-label={t("Remplacer {0}", item.title)}><Icon name="shuffle" size={16} />{t("Changer")}</button>}<button className="gr-secondary gr-danger" onClick={() => dispatch("slot", { id: slot.id, status: "rejected" })} aria-label={t("Retirer {0} du menu", item.title)}><Icon name="trash" size={16} />{t("Retirer")}</button></footer>
      </article>; })}</div>
      {!menuSlots.length && <div className="gr-empty"><h3>{t("Une semaine plus légère commence ici.")}</h3><p>{t("Ajoutez des recettes au panier pour les retrouver ici.")}</p><button className="gr-primary" onClick={() => setTab("discover")}>{t("Découvrir les recettes")}</button></div>}
      <div className="gr-tools"><button className="gr-secondary" onClick={exportCalendar}>{t("Exporter les repas au calendrier")}</button><button className="gr-secondary" onClick={enableReminders}>{t("Rappels hors ligne")}</button></div>
    </>}

    {tab === "basket" && <>
      <section className="gr-section-head"><div><p className="gr-eyebrow">{t("JUSTE CE QU'IL VOUS FAUT")}</p><h2>{t("Ouvrons d'abord les placards.")}</h2><p>{t("Seuls les plats validés remplissent le panier ; cochez ce que vous avez ou ne voulez pas acheter.")}</p></div><div className="gr-actions">
        <button className="gr-secondary" onClick={() => setModal("stores")}><Icon name="settings" size={17} />{t("Mes drives")}</button>
        <button className="gr-primary" disabled={!accepted.length && !list.some((line) => line.needed > 0)} onClick={async () => { if (!(await noyauConfirm(t("Valider ce panier ? Il rejoint Mes semaines et repart vide ; vos plats restent dans Mon menu."), { confirmLabel: t("Valider le panier") }))) return; const entryId = uid(); if (dispatch("basket-complete", { id: entryId, at: new Date().toISOString(), ...(publicBasket.pricedLines === publicBasket.totalLines && publicBasket.totalLines ? { estimateCents: publicBasket.cheapestCents } : {}) })) { setToast(t("Panier validé : retrouvez-le dans Mes semaines.")); setHistoryOpen(entryId); setTab("history"); } }}><Icon name="check" size={17} />{t("J’ai fait mes courses")}</button>
      </div></section>
      <div className="gr-basket-layout">
        <section className="gr-list-card"><header><h3>{t("Ma liste")}{" "}<small>{visibleList.length}{" "}{t("ingrédients")}</small></h3><span>{t("Déjà là / ne pas acheter")}</span></header>
          {visibleList.map((line) => <SwipeRow key={line.ingredientId} className="gr-ingredient-swipe" leading={{ label: line.skipped ? t("Acheter") : t("Ne pas acheter"), icon: line.skipped ? "basket" : "check", tone: "success", onAction: () => dispatch("pantry", { ingredientId: line.ingredientId, skip: !line.skipped }) }} trailing={{ label: t("Retirer du panier"), icon: "trash", tone: "danger", dismiss: true, onAction: () => dispatch("pantry", { ingredientId: line.ingredientId, removed: true }) }}>
            <div className={`gr-ingredient ${line.needed === 0 ? "owned" : ""}`}>
              <div className="gr-ingredient-main"><label><input type="checkbox" checked={line.skipped} onChange={(event) => dispatch("pantry", { ingredientId: line.ingredientId, skip: event.target.checked })} aria-label={t("Ne pas acheter {0}", line.label)} /><span className="gr-ingredient-icon"><Icon name="leaf" size={17} /></span><span><b>{line.label}</b><small>{line.quantity} {line.unit}{" "}{t("nécessaires")}{line.owned > 0 ? t(" · {0} déjà retirés", line.owned) : ""}</small></span></label>{line.recipeIds.length > 0 ? <button type="button" className="gr-ingredient-recipes" onClick={() => setIngredientDetail(line.ingredientId)}>{line.recipeIds.length > 1 ? t("Dans {0} recettes", line.recipeIds.length) : t("Dans 1 recette")}</button> : <small className="gr-ingredient-extra">{t("Ajout personnel")}</small>}</div>
              <label className="gr-owned-qty"><span>{t("J'ai")}</span><input type="number" aria-label={t("Stock de {0}", line.label)} min="0" step={line.unit === "unit" ? 1 : 10} value={state.pantry[line.ingredientId]?.quantity || 0} onChange={(event) => dispatch("pantry", { ingredientId: line.ingredientId, quantity: Number(event.target.value) })} /><small>{line.unit}</small></label>
              <b>{line.needed ? `≈ ${money(line.estimateCents)}` : t("Déjà là ✓")}</b>
              <button className="gr-icon" onClick={() => dispatch("pantry", { ingredientId: line.ingredientId, removed: true })} aria-label={t("Retirer {0} du panier", line.label)} title={t("Retirer du panier")}><Icon name="close" size={16} /></button>
            </div>
          </SwipeRow>)}
          {!visibleList.length && <div className="gr-empty"><h3>{t("Un panier qui attend vos envies.")}</h3><p>{t("Choisissez vos repas, ou ajoutez un essentiel ci-dessous.")}</p></div>}
          {removedList.length > 0 && <div className="gr-removed"><b>{t("Produits retirés")}</b><div className="gr-tools">{removedList.map((line) => <button className="gr-secondary" key={line.ingredientId} onClick={() => dispatch("pantry", { ingredientId: line.ingredientId, removed: false })}>{t("Rétablir {0}", line.label)}</button>)}</div></div>}
          <div className="gr-extra"><select value={extra} onChange={(event) => setExtra(event.target.value)} aria-label={t("Ajouter un produit")}>{Object.values(INGREDIENTS).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select><button className="gr-secondary" onClick={() => dispatch("extra", { ingredientId: extra, quantity: INGREDIENTS[extra].referenceQuantity })}><Icon name="plus" size={16} />{t("Ajouter")}</button></div>
        </section>
        <aside className="gr-summary">
          {accepted.length > 0 && <div className="gr-basket-meals"><b>{t("Plats dans le panier")}</b>{accepted.map((slot) => <div key={slot.id}><span>{recipeFor(state, slot.recipeId)?.title}</span><button className="gr-icon" onClick={() => dispatch("slot", { id: slot.id, status: "rejected" })} aria-label={t("Retirer {0} du panier", recipeFor(state, slot.recipeId)?.title)} title={t("Retirer du panier")}><Icon name="close" size={16} /></button></div>)}</div>}
          <span className="gr-badge">{t("LE PANIER LE MOINS CHER")}</span>
          <h3>{publicBasket.pricedLines ? t("En prenant le moins cher de chaque ingrédient") : t("Estimation de votre panier")}</h3>
          <strong>{publicBasket.pricedLines ? money(publicBasket.cheapestCents) : `≈ ${money(estimate)}`}</strong>
          <p>{publicBasket.pricedLines ? t("{0} ingrédients sur {1} avec un prix relevé, paquets entiers", publicBasket.pricedLines, publicBasket.totalLines) : t("Repère de consommation")}</p>
          {publicBasket.commonLines > 0 && publicBasket.stores.length > 1 && <div className="gr-store-totals"><b>{t("Tout chez une enseigne ({0} ingrédients communs)", publicBasket.commonLines)}</b>{publicBasket.stores.map((store, index) => <div key={store.storeId} className={index === 0 ? "cheapest" : ""}><span>{storeName(store.storeId)}</span><strong>{money(store.commonCents)}</strong></div>)}</div>}
          <dl><div><dt>{t("Plats validés")}</dt><dd>{accepted.length}</dd></div><div><dt>{t("Ingrédients à acheter")}</dt><dd>{list.filter((line) => line.needed > 0).length}</dd></div><div><dt>{t("Retirés grâce au placard")}</dt><dd>{list.filter((line) => line.needed === 0).length}</dd></div><div><dt>{t("Budget indicatif")}</dt><dd>{money(state.settings.budgetCents)}</dd></div>{comparison.best && <div><dt>{t("Cagnotte différée, non déduite")}</dt><dd>{money(comparison.best.loyaltyCents)}</dd></div>}</dl>
          {publicBasket.missing.length > 0 && <div className="gr-summary-note">{t("Sans prix relevé : {0}.", publicBasket.missing.join(", "))}</div>}
          {comparison.best && <button className="gr-primary" disabled={busy || Boolean(pending) || !online} onClick={prepareCheckout}>{t("Préparer le transfert")}{" "}<Icon name="arrow" size={17} /></button>}
          <button className="gr-secondary" onClick={() => shareList(shoppingText(state, comparison))}>{t("Partager ma liste")}</button>
          <small>{t("2 enseignes maximum · validation finale chez l'enseigne · aucun paiement automatique")}</small>
        </aside>
      </div>
      {publicBasket.totalLines > 0 && <section className="gr-comparison gr-price-table"><div className="gr-section-head"><div><p className="gr-eyebrow">{t("ON COMPARE LES VRAIS CHIFFRES")}</p><h2>{t("Le moins cher, ingrédient par ingrédient.")}</h2><p className="gr-fine">{scanDate ? t("Prix lus le {0}. Rayons carrefour.fr, catalogues E.Leclerc et relevés Open Prices, avec date et magasin.", dateTime(scanDate)) : !online ? t("Hors ligne : derniers prix connus.") : t("Lecture des prix en cours…")}</p></div></div>
        {publicBasket.rows.map((row) => <article key={row.ingredientId} className={row.best ? "" : "unpriced"}><strong>{row.label}<small>{row.needed} {row.unit}</small></strong>{row.best ? <><div className="gr-price-best"><b>{money(row.best.totalCents)}</b><span>{storeName(row.best.storeId)}</span></div><button className="gr-price-source" onClick={() => openExternal(row.best.sourceUrl).catch(fail)}>{row.best.label} · {row.best.loose ? t("au poids, {0} le kg", money(row.best.priceCents)) : `${row.best.packs} × ${row.best.packaging}`}<small>{row.best.place} · {new Date(row.best.observedAt).toLocaleDateString(locale())} ↗</small></button>{Object.values(row.byStore).filter((item) => item.storeId !== row.best.storeId).map((item) => <small className="gr-price-other" key={item.storeId}>{storeName(item.storeId)} : {money(item.totalCents)}</small>)}</> : <small className="gr-price-none">{t("Aucun prix relevé")}</small>}</article>)}
      </section>}
      {(comparison.options.length > 0 || state.offers.length > 0) && <section className="gr-comparison"><div className="gr-section-head"><div><p className="gr-eyebrow">{t("VOS RELEVÉS")}</p><h2>{t("Un ou deux arrêts, pas plus.")}</h2></div></div><div className="gr-compare-grid">{comparison.options.map((option) => <article key={option.carts.map((cart) => cart.id).join("-")}><span>{option.ready ? t("✓ Conditions remplies") : t("À compléter")}</span><h3>{option.carts.map((cart) => storeName(cart.id)).join(" + ")}</h3><strong>{money(option.checkoutCents)}</strong><p>{t("Cagnotte future :")}{" "}{money(option.loyaltyCents)}{" "}{t("· net théorique")}{" "}{money(option.effectiveCents)}</p>{option.warnings.map((warning) => <small key={warning}>{t("Attention :")}{" "}{warning}</small>)}</article>)}</div></section>}
    </>}

    {tab === "deals" && <>
      <section className="gr-section-head"><div><p className="gr-eyebrow">{t("DES PROMOS UTILES, PAS DU STOCK EN PLUS")}</p><h2>{t("Les derniers bons plans.")}</h2><p>{scanDate ? t("Lus le {0}.", dateTime(scanDate)) : !online ? t("Hors ligne : derniers prix connus.") : t("Lecture des catalogues en cours…")}</p></div></section>
      {deals.length > 0 ? <div className="gr-deal-grid">{deals.filter((deal) => !deal.endsAt || deal.endsAt >= dateParis()).map((deal) => <DealCard key={deal.id} deal={deal} needed={neededIds.has(deal.ingredientId)} onError={setToast} />)}</div> : catalogueScan && !catalogueScan.running && <p className="gr-fine">{t("Aucun bon plan lu pour le moment.")}</p>}
      <section className="gr-auto-catalogue"><h3>{t("D’où viennent les prix")}</h3><SourceLines scan={catalogueScan} network={online} /><div className="gr-tools">{RETAILERS.map((retailer) => <button className="gr-secondary" key={retailer.id} onClick={() => openExternal(retailer.leaflet).catch(fail)}>{t("{0} ↗", retailer.name)}</button>)}</div></section>
      <details className="gr-manual-prices"><summary>{t("Ajouter mes propres relevés")}</summary><div className="gr-actions"><button className="gr-secondary" onClick={() => setModal("prices")}>{t("Importer CSV")}</button><button className="gr-secondary" onClick={() => { setOfferCandidate(null); setModal("offer"); }}>{t("Ajouter un relevé")}</button><button className="gr-link" onClick={() => setModal("stores")}>{t("Régler ma carte et mon magasin")}</button></div></details>
      <div className="gr-offers">{state.offers.map((offer) => <article key={offer.id}><span><Icon name="leaf" size={17} /></span><div><h3>{offer.label}</h3><p>{storeName(offer.storeId)} · {offer.packQuantity} {INGREDIENTS[offer.ingredientId]?.unit}{" "}{t("· relevé")}{" "}{new Date(offer.observedAt).toLocaleDateString(locale())}</p><ExternalLink href={offer.sourceUrl} onError={setToast}>{t("Voir la source ↗")}</ExternalLink></div><b>{money(offer.priceCents - offer.instantDiscountCents)}<small>{offer.loyaltyCents ? t("+ {0} cagnottés si éligible", money(offer.loyaltyCents)) : t("Votre relevé")}</small></b><button className="gr-icon" aria-label={t("Supprimer le relevé {0}", offer.label)} onClick={() => dispatch("offer-delete", { id: offer.id })}><Icon name="close" size={16} /></button></article>)}</div>
    </>}

    {tab === "likes" && (() => {
      const all = allRecipes(state);
      const kept = all.filter((item) => state.preferences[item.id] === "favorite" || inBasket(item.id));
      const ignored = all.filter((item) => state.preferences[item.id] === "disliked");
      return <>
        <section className="gr-section-head"><div><p className="gr-eyebrow">{t("VOS CHOIX")}</p><h2>{t("Mes favoris")}</h2><p>{t("Retrouvez vos favoris et les plats ajoutés au menu.")}</p></div></section>
        <div className="gr-recipe-grid">{kept.map((item) => <RecipeCard key={item.id} recipe={item} state={state} onOpen={(id) => { setDetailError(""); setSelected(id); }} onFavorite={favorite} basketAction={basketActionFor(item.id)} />)}</div>
        {!kept.length && <div className="gr-empty"><p>{t("Vos favoris et plats ajoutés au menu apparaîtront ici.")}</p></div>}
        {ignored.length > 0 && <section className="gr-section-head"><h2>{t("Recettes ignorées")}</h2></section>}
        <div className="gr-tools">{ignored.map((item) => <button className="gr-secondary" key={item.id} onClick={() => dispatch("preference", { recipeId: item.id, value: "neutral" })}>{t("Réafficher {0}", item.title)}</button>)}</div>
      </>;
    })()}

    {tab === "history" && <>
      <section className="gr-shopping-history"><div className="gr-section-head"><div><p className="gr-eyebrow">{t("VOS SEMAINES")}</p><h2>{t("Paniers validés")}</h2><p>{t("Retrouvez vos menus et listes enregistrés.")}</p></div></div>
        {[...(state.shoppingHistory || [])].reverse().map((entry, index) => <details className="gr-shopping-history-item" key={entry.id} open={historyOpen ? historyOpen === entry.id : index === 0}>
          <summary onClick={(event) => { event.preventDefault(); setHistoryOpen(historyOpen === entry.id ? "none" : entry.id); }}><strong>{t("Semaine du {0}", new Date(entry.at).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" }))}</strong><small>{`${tCount(entry.meals.length, "{0} plat", "{0} plats")} · ${tCount(entry.lines.length, "{0} produit", "{0} produits")}`}{entry.estimateCents ? ` · ${money(entry.estimateCents)}` : ""}</small></summary>
          {entry.meals.length ? <div className="gr-history-meals">{entry.meals.map((meal, mealIndex) => { const item = recipeFor(state, meal.recipeId); const copy = <span><b>{meal.title}</b><small>{longDay(meal.date)} · {tCount(meal.portions, "{0} portion", "{0} portions")}</small></span>; return item ? <button key={`${meal.recipeId}-${mealIndex}`} onClick={() => setSelected(item.id)} aria-label={t("Voir {0}", meal.title)}><RecipePhoto recipe={item} />{copy}</button> : <div key={`${meal.recipeId}-${mealIndex}`}>{copy}</div>; })}</div> : <p>{t("Aucun repas enregistré.")}</p>}
          {entry.meals.some((meal) => recipeFor(state, meal.recipeId)) && <button className="gr-secondary" onClick={() => { for (const recipeId of entry.meals.map((meal) => meal.recipeId).filter((id) => recipeFor(state, id) && !inBasket(id))) chooseRecipe(recipeId); }}><Icon name="cart" size={16} />{t("Remettre ce menu au panier")}</button>}
          <details className="gr-history-list"><summary>{t("Liste de courses ({0})", entry.lines.length)}</summary><ul>{entry.lines.map((line) => <li key={line.ingredientId}>{line.label} · {line.quantity} {line.unit}</li>)}</ul></details>
        </details>)}
        {!(state.shoppingHistory || []).length && <p className="gr-fine">{t("Aucun panier validé pour le moment.")}</p>}
      </section>
      <div className="gr-tools"><button className="gr-secondary" onClick={() => setModal("household")}>{t("Modifier mes habitudes alimentaires")}</button></div>
      <section className="gr-section-head"><div><p className="gr-eyebrow">{t("LES PETITES HABITUDES QUI COMPTENT")}</p><h2>{t("Vos essentiels reviennent ici.")}</h2><p>{t("Suggestions calculées uniquement à partir de vos commandes importées.")}</p></div><button className="gr-primary" onClick={() => setModal("orders")}>{t("Importer mon historique")}</button></section>
      {frequent.length > 0 && <div className="gr-frequent">{frequent.map((item) => <button key={item.id} onClick={() => dispatch("extra", { ingredientId: item.id, quantity: item.referenceQuantity })}><span><Icon name="leaf" size={17} /></span><b>{item.label}</b><small>{tCount(item.count, "{0} commande", "{0} commandes")}</small><Icon name="plus" size={16} /></button>)}</div>}
      <div className="gr-order-list">{state.orders.map((order) => <article key={order.id}><span><Icon name="cart" /></span><div><h3>{storeName(order.storeId)}</h3><p>{new Date(`${order.date}T12:00:00`).toLocaleDateString(locale())} · {order.lines.length}{" "}{t("produits · historique importé")}</p><small>{order.lines.map((line) => INGREDIENTS[line.ingredientId]?.label).join(", ")}</small></div><b>{money(order.lines.reduce((sum, line) => sum + line.priceCents, 0))}</b></article>)}</div>
      {!state.orders.length && <div className="gr-empty"><h3>{t("On apprend vos habitudes avec vous.")}</h3><p>{t("Aucune commande inventée : importez vos relevés, puis retrouvez vos produits fréquents.")}</p><button className="gr-secondary" onClick={() => setModal("orders")}>{t("Importer un premier historique")}</button></div>}
    </>}

    <footer className="gr-bottom"><span><Icon name="leaf" size={17} />{t("Simple, varié, à votre rythme.")}</span><small>{t("Repères indicatifs, prix datés seulement · aucune commande automatique")}</small><div><button className="gr-link" onClick={() => setModal("household")}>{t("Mes préférences")}</button></div></footer>
    <ImportQueuePanel items={importItems} queue={importQueue} onError={setToast} onReview={(item, result) => { setEditingRecipe(null); setImportToReview({ ...item, result }); setModal("custom-recipe"); }} />
    {toast && <div className="gr-toast" role="status">{toast}<button onClick={() => setToast("")} aria-label={t("Fermer le message")}>×</button></div>}

    {recipe && <Modal title={recipe.title} subtitle={recipe.subtitle} onClose={() => setSelected(null)} wide><div className="gr-detail">
      <RecipePhoto recipe={recipe} />
      <div className="gr-detail-info">
        <div className="gr-recipe-arrows"><button className="gr-secondary" onClick={() => changeRecipe(-1)}>{t("← Précédente")}</button><button className="gr-secondary" onClick={() => changeRecipe(1)}>{t("Suivante →")}</button></div>
        <div className="gr-detail-stats"><span>{recipe.minutes} min</span><span>{tCount(state.settings.people, "{0} portion", "{0} portions")}</span><span>≈ {money(recipe.estimateCents / recipe.servings)}{" "}{t("/ pers.")}</span></div>
        <h3>{t("Dans votre panier")}</h3>
        <ul className="gr-detail-ingredients">{recipe.ingredients.map((item) => <li key={item.ingredientId}><span>{INGREDIENTS[item.ingredientId]?.label}</span><b>{Math.round(item.quantity * state.settings.people / recipe.servings)} {INGREDIENTS[item.ingredientId]?.unit}</b></li>)}</ul>
        <p className="gr-fine">{t("Allergènes identifiés :")}{" "}{recipe.allergens.join(", ") || t("aucun dans la recette de base")}{t(". Vérifiez les étiquettes et traces.")}{" "}{recipe.imageData ? t("Image importée de la source") : (recipe.familyId === "essentials" || recipe.hasMatchedImage) ? recipe.imageDisclosure : t("Illustration des ingrédients, présentation indicative")}.</p>
        {recipe.sourceUrl && <button className="gr-link" onClick={() => openExternal(recipe.sourceUrl).catch(fail)}>{t("Voir la recette source ↗")}</button>}
        {recipe.familyId === "personal" && <div className="gr-tools"><button className="gr-secondary" onClick={() => { setEditingRecipe(recipe); setImportToReview(null); setSelected(null); setModal("custom-recipe"); }}>{t("Modifier ma recette")}</button><button className="gr-link" onClick={async () => { if (await noyauConfirm(t("Supprimer cette recette personnelle ?"), { tone: "danger", confirmLabel: t("Supprimer") }) && dispatch("custom-recipe-delete", { id: recipe.id })) setSelected(null); }}>{t("Supprimer")}</button></div>}
        {!compatible(recipe, state.settings) && <p className="gr-error" role="status">{t("Cette recette ne correspond pas à vos contraintes alimentaires.")}</p>}
        {detailError && <p className="gr-error" role="alert">{detailError}</p>}
        <div className="gr-detail-cta">{inBasket(recipe.id) ? <button className="gr-secondary" onClick={() => { basketActionFor(recipe.id).onClick(); setSelected(null); }}><Icon name="close" size={18} />{" "}{t("Retirer du panier")}</button> : <button className="gr-primary" disabled={!compatible(recipe, state.settings, recipe.ingredients.map((item) => item.ingredientId))} onClick={() => chooseRecipe(recipe.id)}><Icon name="cart" size={18} />{" "}{t("Ajouter au panier")}</button>}<button className="gr-secondary" onClick={() => favorite(recipe.id)}>{t("♡ Favori")}</button></div>
        <button className="gr-link gr-ignore" onClick={() => { dispatch("preference", { recipeId: recipe.id, value: "disliked" }); setSelected(null); setToast(t("Recette ignorée : retrouvez-la dans Mes favoris pour la réafficher.")); }}><Icon name="ban" size={14} />{" "}{t("Ne plus me proposer cette recette")}</button>
      </div>
      <div className="gr-steps"><h3>{t("On passe en cuisine.")}</h3>{recipe.inferredSteps && <p className="gr-fine">{t("Étapes proposées par IA à partir des ingrédients : vérifiez-les avant de cuisiner.")}</p>}{recipe.inferredQuantities && <p className="gr-fine">{t("Certaines quantités sont estimées par IA : vérifiez-les avant enregistrement.")}</p>}{recipe.steps.map((step, index) => <div key={`${index}-${step}`}><b>{index + 1}</b><p>{step}</p></div>)}<small>{t("Temps indicatifs : adapter à votre matériel, à la taille des morceaux et à la cuisson complète des aliments.")}</small></div>
    </div></Modal>}

    {modal === "custom-recipe" && <CustomRecipeForm key={editingRecipe?.id || importToReview?.id || "new"} recipe={editingRecipe} imported={importToReview?.result} dispatch={dispatch} onQueue={(url) => importQueue.enqueue(url)} onSaved={() => { if (importToReview) importQueue.remove(importToReview.id).catch(fail); setImportToReview(null); }} onClose={() => setModal(null)} notify={setToast} />}
    {modal === "household" && <Household state={state} dispatch={dispatch} onClose={() => setModal(null)} notify={setToast} />}
    {modal === "stores" && <StoreSettings state={state} dispatch={dispatch} onClose={() => setModal(null)} onError={setToast} />}
    {modal === "offer" && <OfferForm candidate={offerCandidate} state={state} dispatch={dispatch} onClose={() => { setOfferCandidate(null); setModal(null); }} notify={setToast} />}
    {modal === "orders" && <OrderImport state={state} dispatch={dispatch} onClose={() => setModal(null)} notify={setToast} />}
    {modal === "prices" && <PriceImport state={state} dispatch={dispatch} onClose={() => setModal(null)} notify={setToast} />}
    {ingredientDetail && <Modal title={INGREDIENTS[ingredientDetail]?.label || t("Ingrédient")} subtitle={t("RECETTES DU PANIER")} onClose={() => setIngredientDetail(null)}><div className="gr-ingredient-recipe-list">{(list.find((line) => line.ingredientId === ingredientDetail)?.recipeIds || []).map((id) => { const item = recipeFor(state, id); return item ? <button type="button" className="gr-secondary" key={id} onClick={() => { setIngredientDetail(null); setSelected(id); }}>{item.title}</button> : null; })}</div></Modal>}
    {checkout && <Modal title={t("Votre liste est prête.")} subtitle={t("TRANSFERT ASSISTÉ, PAS COMMANDE CONFIRMÉE")} onClose={() => setCheckout(null)}>
      <p className="gr-fine">{t(checkout.message)}</p>
      {checkout.carts.map((cart) => <article className="gr-checkout-cart" key={cart.id}><h3>{cart.retailer.name} · {money(cart.subtotalCents + cart.feesCents)}</h3><ul>{cart.lines.map((line) => <li key={line.ingredientId}>{line.label} · {tCount(line.packs, "{0} paquet ·", "{0} paquets ·")}{" "}{money(line.checkoutCents)}<small>{t("Surplus :")}{" "}{line.surplus} {line.unit}</small></li>)}</ul><button className="gr-primary" onClick={() => openExternal(cart.retailer.url).catch(fail)}>{t("Ouvrir mon compte officiel ↗")}</button></article>)}
      <button className="gr-secondary" onClick={() => shareList(checkout.text)}>{t("Partager / copier la liste")}</button>
    </Modal>}
    <DialogHost />
  </div>;
}

function App() {
  const [context, setContext] = useState(null);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const take = (next) => { setLanguage(next.language); applyContext(next); setContext(next); };
    const stop = onContext(take);
    noyau.context().then(take, () => {});
    // Without an answer (page opened outside Noyau), show French rather than nothing.
    const timer = setTimeout(() => setWaited(true), 1500);
    return () => { stop(); clearTimeout(timer); };
  }, []);
  if (!context && !waited) return null;
  return <GroceriesView context={context || { online: false }} />;
}

createRoot(document.getElementById("root")).render(<App />);
