# Les Ailes Tricolores — 15 améliorations demandées
Chaque changement est testé en simulation avant une publication Test. Stable reste
inchangée. Un test sous Windows avec télémétrie simulée ne valide pas
le comportement de l’IA dans MSFS 2024.

| nº | Objectif | Critère utile pour décider si c’est prêt |
|---:|---|---|
| 1 | Prolonger l’approche d’un contact ADS-B jusqu’à la porte | Même avion confirmé en air, au sol, hors piste et au poste ; aucun atterrissage annoncé sur perte de contact. |
| 2 | Départs du jour | Vols réels datés à l’heure du simulateur, puis un seul objet si le même indicatif apparaît en ADS-B ; distinction horaire/observation. |
| 3 | Terminaux par compagnie | Livrée choisie et poste compatible avec l’opérateur, taille disponible et scène ; aucune attribution non confirmée. |
| 4 | Pistes parallèles | Pas de blocage sur l’axe voisin sauf intersection ou conflit réellement détecté ; vérifier à LFPG. |
| 5 | Densité et performances | Mesure crédible ou mode manuel explicite ; protéger les contacts en finale et éviter le clignotement d’objets. |
| 6 | Remise de gaz | Émettre la consigne une fois, abandonner l’ancienne clairance, transférer quand la remontée est vérifiée et réautoriser une nouvelle approche. |
| 7 | Espacement par cap | Quand le ralentissement est refusé, proposer un cap extérieur validé, puis retourner vers l’axe sans changer de palier. |
| 8 | Direct en arrivée | Un point de STAR vérifié, aucun raccourci s’il contourne une contrainte ou en cas de trafic ambigu. |
| 9 | Changement de piste cohérent | Cause expliquée, ancienne approche invalidée, même piste transmise au Tracker et au Copilote pour le même plan. |
| 10 | Descente sous contrainte | Motif du maintien, surveillance de la contrainte et nouvelle clairance lorsque celle-ci est levée. |
| 11 | Demandes FR/EN naturelles | Reconnaître refus de vitesse, direct et autre piste, sans inventer d’autorisation. |
| 12 | Collationnement ciblé | Corriger seulement l’altitude lorsqu’elle seule est erronée, sans accepter le mauvais niveau. |
| 13 | Radio et trafic confirmé | Pendant le PTT, les avions suivis ne couvrent pas la parole ou la clairance du pilote ; aucune fausse transmission d’IA. |
| 14 | File explicable au radar | Afficher rang, indicatif et écart à partir d’avions confirmés sur le même axe, pas d’après une ligne horaire. |
| 15 | Journal de vol | Enregistrer raison, piste et action lors d’un maintien, d’un changement de piste ou d’une reprise de descente. |

Priorité au premier vol de recette à Paris-CDG. Les fonctions pas encore validées
ne sont pas annoncées comme terminées. Les modes dépendant des données ADS-B
conservent leurs limites de couverture, de débit et d’heure du simulateur.

## Préversion Test.46 : première tranche
- **27R :** essai natif désactivé par défaut, pour une arrivée ADS-B liée sans
  ambiguïté à un horaire connu. Les étapes de toucher et dégagement exigent une
  télémétrie concordante. L’identification du poste et l’affectation des terminaux
  par compagnie ne sont pas garanties : MSFS choisit encore les postes.
- **Flux :** départs datés proches prioritaires, rapprochement ADS-B sans changement
  d’objet, choix de livrée strict, anticipation des traversées. Avec l’économie
  de mémoire, la [mesure visuelle de MSFS](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/api-reference/structures-and-enumerations/simconnect_recv_event_frame/)
  ajuste seulement le trafic programmé distant, avec hystérésis.
- **Vol :** remise de gaz et réarmement de l’approche après remontée et géométrie
  confirmées ; cap d’espacement après « impossible » dans un couloir extérieur
  limité à la 27R ; direct au prochain point STAR vérifié à Bordeaux seulement.
- **Radio et suivi :** changement de piste par radio avant verrouillage, annonce
  de la piste au Tracker et au Copilote via les liaisons existantes, motifs de
  maintien et reprise journalisés, correction de montée ciblée et priorité PTT.
- **À vérifier dans MSFS :** suivi natif au sol et cohérence des postes, guides
  de reprise, effet FPS et transmissions au micro. Aucun essai Windows automatisé
  ne prouve qu’un vol a eu lieu dans MSFS.
