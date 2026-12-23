# Fleet — stato e prossimi passi

La direzione del prototipo è stata accettata in conversazione. Le modifiche alle card e il refinement sono ancora da completare.

- Prototipo: `index.html`; proposta componenti: `brand-dashboard-proposal.css`; scelte e reference: `architettura-informativa.md`.
- Card #903: creata, collegata all'epica #716 e alla board in Todo. Refinement e task breakdown non ancora fatti.
- Refinement: usare workflow `refinement` con Astra; la prima apertura di `workflow.mjs start refinement --card 903 --engine codex` non ha prodotto risposta ed è stata interrotta. Verificare eventuale run/lock prima di riprendere.
- Aggiornare le card UI direttamente interessate #881, #886–889, #892–893 e #895–899; valutare #890–891, #900, #885, #894 e l'epica #716 per coerenza di dati, test, documentazione e dipendenze.
- Verificare tutte le story #878–903: #878–902 hanno già breakdown; #903 no. Per ogni card che impatta documentazione aggiungere AC verificabile e task dedicato o estendere un task esistente, mantenendo mappa AC/task e test plan coerenti. #890 e #891 hanno già copertura esplicita, da riesaminare rispetto al design finale.
- Verificare in #903 link diretti alle PR corrette e tracker/code host differenti, più run o PR, fallback, permessi, gerarchia e conservazione contesto. Un repo ha una Board.
- L'audit segnala che #890 T3 dipende dalla guida #891: verificare il grafo dell'epica prima di modificare dipendenze.
- Il prototipo usa dati finti; l'estensione brand è proposta, non ancora parte di `@pair/brand`.
