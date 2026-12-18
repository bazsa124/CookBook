# kotlinx.serialization keeps its generated serializers via annotations.
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers class dev.cookbook.** {
    *** Companion;
}
-keepclasseswithmembers class dev.cookbook.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# gomobile bindings (tsnode.aar): Go calls back into these classes through JNI.
-keep class go.** { *; }
-keep class dev.cookbook.go.** { *; }
