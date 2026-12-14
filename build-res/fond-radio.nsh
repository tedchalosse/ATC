; Le ZIP personnel contient un JPEG à côté de l'exécutable.
; Sans ce fichier, le même installateur conserve le thème standard.
!macro customInstall
  IfFileExists "$EXEDIR\Fond-Radio.jpg" 0 atc_fond_radio_done
  CopyFiles /SILENT "$EXEDIR\Fond-Radio.jpg" "$INSTDIR\resources"
  atc_fond_radio_done:
!macroend
