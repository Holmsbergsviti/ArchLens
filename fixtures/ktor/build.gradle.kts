plugins { kotlin("jvm") version "1.9.24"; id("io.ktor.plugin") version "2.3.11" }
dependencies {
    implementation("io.ktor:ktor-server-netty")
    implementation("io.ktor:ktor-client-cio")
    implementation("org.jetbrains.exposed:exposed-jdbc:0.50.0")
    implementation("org.postgresql:postgresql:42.7.3")
}
