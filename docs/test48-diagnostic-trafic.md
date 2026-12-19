# Test.48 — Suivre les avions réellement pris en compte

Dans **Trafic → Diagnostic**, l'ATC sépare les vols repérés ou programmés,
les modèles absents, les refus ou l'attente de position, et les contacts dont
MSFS renvoie bien la position. La distance du contact confirmé le plus proche
permet de choisir un avion à chercher dans MSFS. Cette mesure ne garantit
pas que le modèle 3D est rendu ou visible depuis le cockpit.

L'ATC peut annoncer une descente ou une montée à un avion qu'il guide en
croisière. Cette annonce ne suffit pas à vérifier son comportement : la
réponse radio du pilote IA n'est jouée que si les mesures d’altitude pression
du même objet montrent un mouvement cohérent vers le niveau demandé.
La confirmation en palier est suivie séparément et un écart ou une perte du
suivi ne produit pas de réponse fictive.

Pour le premier essai, noter la version, l’indicatif et la distance d’un contact
confirmé ; vérifier si son modèle apparaît réellement dans MSFS. Pour le test
radio, comparer une consigne IA sur la fréquence actuelle à la réponse et au
niveau relevé par le diagnostic. Ce sont des fonctions de simulation.
