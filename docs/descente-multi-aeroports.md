# Descente ATC LAT — simulation MSFS uniquement

Reproduction : LAT5345, Bordeaux → Toulouse, FL190, ILS 32R attendu. Deux
demandes reçues (15:27 et 15:33 UTC) sans niveau inférieur ; le centre a
transféré l'avion au FL190. Le journal ne permet pas de reconstituer le
navlog exact. Le test utilise donc un trajet synthétique volontairement
sans T/D, sans niveau de navlog et avec une piste planifiée différente.

* Priorité au navlog exploitable et aux restrictions publiées reconnues.
* Repli commun aux aéroports quand la position correspond au trajet :
  T/D du plan si présent, sinon fenêtre estimée par distance et altitude.
  Ce calcul peut déclencher une première clairance haute au centre et des
  paliers de poursuite, même sans modèle ILS dédié. Pas de nouveau palier
  si l'avion n'est pas encore proche du précédent en mode automatique.
* Un terrain sans profil connu ne reçoit pas de nouvelle altitude de
  finale par ce mécanisme. Le plancher de simulation (au moins 12 000 ft
  et 8 000 ft au-dessus du terrain, arrondi) n'est pas une MVA réelle.
  Les données absentes ou un avion hors route restent des cas de maintien.
* Toulouse LFBO ILS Z 32R : IO32R à **3 000 ft QNH**, à **11,3 NM du
  seuil** (11,5 DME TD). L'ATC ne propose l'interception qu'avec les
  conditions de position, cap, altitude et pente déjà vérifiées par le
  moteur. Valeur spécifique à cette finale, pas aux autres pistes.
* Le journal indique l'origine d'un palier ou l'absence de cible sur
  demande, sans journaliser tout le plan de vol.

Source : [SIA France, LFBO IAC RWY32R FNA ILS Z LOC Z, eAIP du 26 novembre 2026](https://www.sia.aviation-civile.gouv.fr/media/dvd/eAIP_26_NOV_2026/FRANCE/AIRAC-2026-11-26/html/eAIP/Cartes/LFBO/AD_2_LFBO_IAC_RWY32R_FNA_ILS_Z_LOC_Z.pdf).
