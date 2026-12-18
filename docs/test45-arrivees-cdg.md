# Test.45 — File d’arrivées à Paris-CDG

L’ATC de simulation peut te proposer une vitesse plus basse si un avion
confirmé dans MSFS arrive devant toi sur le même axe et que tu le rattrapes.
La consigne est facultative, se termine à 12 NM du seuil et ne change ni ta
procédure, ni ton altitude, ni l’autorisation ILS. La file affiche l’indicatif
et la distance tant que le contact reste suivi.

## Essai à faire dans MSFS 2024
1. Charger un plan à destination de LFPG et utiliser une arrivée ILS. Faire
   fonctionner un seul injecteur. Garder les modèles FSLTL installés.
2. En approche intermédiaire, suivre un avion de la file qui arrive dans le
   même sens. Vérifier la vitesse proposée et l’indicatif sur la page Radio.
3. Vérifier qu’un avion sur une piste parallèle ne produit pas la même
   consigne, que l’ATC ne propose pas de ralentissement en courte finale et
   que le transfert Tour reste normal.
4. Si quelque chose ne colle pas : noter version, piste, heure, indicatif
   et source du contact, puis exporter le journal.

Les seuils sont volontairement limités à cet essai de simulation à CDG. Cette
version n’ajoute pas de vecteurs d’évitement ni de gestion complète des
remises de gaz.

## Activer les approches basées sur du trafic réel
Dans **Réglages → Trafic**, coche **Créer le trafic** et **Approches réelles
ADS-B à CDG · expérimental**. Ce mode est désactivé par défaut. Charge un plan
touchant LFPG et garde l’horloge du simulateur à moins de 15 minutes de l’heure
UTC réelle. La couverture dépend des observations disponibles chez adsb.lol.
Un avion détecté n’est compté dans le simulateur qu’après réception de sa
position depuis MSFS. Cette première version reconstitue uniquement le segment
d’approche : elle retire les avions ADS-B avant la courte finale, sans prétendre
reproduire leurs atterrissages ou leur roulage réel.
