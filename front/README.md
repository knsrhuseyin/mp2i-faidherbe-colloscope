# Front — Cloudflare Pages

Voir aussi le [guide complet des fichiers et des parcours de données](../README.code.md).

Site statique en HTML, CSS et JavaScript, sans étape de compilation.

Avant le premier déploiement, ouvre `config.js` et remplace `CHANGE-ME` par l’URL publique du Worker, sans `/` final.

Dans le projet Cloudflare Pages relié à GitHub :

- **Framework preset** : None
- **Root directory** : `front`
- **Build command** : `exit 0`
- **Build output directory** : `.`

Pour tester localement :

```bash
python3 -m http.server 8080
```

Ouvre ensuite `http://127.0.0.1:8080`.

## Organisation du front

- `app.js` : état du planning public et rafraîchissement.
- `planning-model.mjs` : dates, import/normalisation JSON et calcul des colles, avec cache par version des données et groupe.
- `admin.mjs` : édition, import/export et sauvegarde du brouillon avec sa version d’origine.
- `api-client.mjs` : client JSON commun au planning, aux Documents et aux rappels ; lectures simultanées regroupées par session, délai maximal et annulation explicite. Les écritures ne sont jamais regroupées ni réémises automatiquement.
- `dom.mjs` : mise à jour des blocs et lignes conservées par identifiant. Les boutons gardent leur focus et la bande des semaines n’est recentrée que lors d’une sélection explicite.
- `navigation.js` : pages Planning, Documents et Rappels, liens directs `#planning`, `#documents`, `#rappels`, historique du navigateur et rubrique active.
- `group-picker.js` : choix du groupe partagé entre ordinateur et mobile, recherche par groupe ou nom, confirmation et mémorisation locale.
- `documents.js` : bibliothèque privée Prépa Sync ; quitter la page annule ses lectures en cours.
- `notifications.js` : installation PWA, abonnements et réglages dans la page Rappels, avec délais rapides ou personnalisés.
- `navigation.css` : mise en page des nouvelles rubriques et du choix des groupes à partir des couleurs du thème actif.

Les modules sont ajoutés au cache de la coque PWA. Les réponses de l’API, documents et sessions restent hors de ce cache.

## Statistiques privées

L’onglet Statistiques de l’admin lit les rapports Cloudflare Web Analytics du seul domaine de production (site et hostname imposés côté serveur). Il distingue visites et pages vues ; il affiche des agrégats, pas des personnes uniques. Les périodes 1, 7 et 30 jours sont des jours UTC, dont la journée courante partielle.

Les relevés initiaux sont enregistrés avec leur date réelle. Pour l’actualisation automatique, le propriétaire peut fournir dans l’onglet un jeton limité au compte de Collo avec Account Analytics / Read. Il est testé avant enregistrement, chiffré AES-GCM avec une clé dérivée de SESSION_SECRET et jamais renvoyé au navigateur. Les écritures exigent une session admin et une origine autorisée. Un cache de cinq minutes limite les appels ; une panne conserve le dernier relevé avec un avertissement. La déconnexion retire seulement le jeton et conserve les rapports.

La migration ciblée `0007_admin_analytics.sql` crée une table indépendante et ne touche ni au planning ni aux rappels. `SESSION_SECRET` doit rester stable pour déchiffrer le jeton ; après rotation, le propriétaire doit le saisir de nouveau.
