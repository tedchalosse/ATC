# ATC — Les Ailes Tricolores

Contrôle aérien et trafic pour Microsoft Flight Simulator 2024.

- Suit votre vol **SimBrief** de la porte à la porte et vous parle poste après poste.
- **Voix de qualité** Microsoft Azure avec effet radio ; vous répondez par boutons, au clavier ou à la voix.
- Pistes en service selon le vent, pistes fermées, attente au point d'arrêt et en finale quand la piste est occupée.
- **Trafic** : avions Les Ailes Tricolores (programme du jour) et autres compagnies (horaires réels), modèles FSLTL.

## Il faut

- MSFS 2024 sur PC, un compte SimBrief ;
- une clé **Azure Speech** (niveau gratuit F0) pour les voix et la reconnaissance vocale ;
- les modèles **FSLTL** dans le dossier Community. Les horaires intégrés des autres compagnies fonctionnent sans compte. Pour les compléter, importe un CSV en UTC ou charge depuis les réglages une page de programme FlightAware AeroAPI avec ta clé personnelle.

Coupez le trafic IA de base du simu et Beyond ATC : ATC gère tout seul.

## Développement

```
npm install
npm test
npm start
```

- Version de test : pousser une branche `test-…` → l'installateur est rangé dans l'onglet Actions.
- Publier une version : changer la version dans `package.json`, compléter `src/changelog.json`, pousser le tag `vX.Y.Z`.
