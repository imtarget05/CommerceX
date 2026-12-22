package demo.finance;

import java.security.KeyFactory;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.*;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.oauth2.core.*;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.web.SecurityFilterChain;

@Configuration
@ConditionalOnWebApplication
class FinanceSecurity {
    @Bean
    JwtDecoder decoder(@Value("${finance.jwt-key}") String encoded,
                       @Value("${finance.issuer}") String issuer) throws Exception {
        var spec = new X509EncodedKeySpec(Base64.getDecoder().decode(encoded));
        var key = (RSAPublicKey) KeyFactory.getInstance("RSA").generatePublic(spec);
        var decoder = NimbusJwtDecoder.withPublicKey(key).build();
        OAuth2TokenValidator<Jwt> scope = token ->
            token.getAudience()!=null && token.getAudience().contains("commerce-finance")
            && "commerce-demo".equals(token.getClaims().get("tenant_id"))
            && token.getExpiresAt()!=null && token.getSubject()!=null && !token.getSubject().isBlank()
            ? OAuth2TokenValidatorResult.success()
            : OAuth2TokenValidatorResult.failure(new OAuth2Error("invalid_token"));
        decoder.setJwtValidator(new DelegatingOAuth2TokenValidator<>(JwtValidators.createDefaultWithIssuer(issuer),scope));
        return decoder;
    }

    @Bean
    SecurityFilterChain filter(HttpSecurity http) throws Exception {
        return http.csrf(c->c.disable()).sessionManagement(s->s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(a->a
                .requestMatchers(HttpMethod.POST,"/finance/v1/imports").hasAuthority("SCOPE_finance:import")
                .requestMatchers(HttpMethod.GET,"/finance/v1/cases","/finance/v1/journals/*").hasAuthority("SCOPE_finance:read")
                .requestMatchers(HttpMethod.POST,"/finance/v1/cases/*/review").hasAuthority("SCOPE_finance:review")
                .requestMatchers(HttpMethod.POST,"/finance/v1/refund-intents").hasAuthority("SCOPE_finance:refund")
                .requestMatchers(HttpMethod.POST,"/finance/v1/refund-intents/*/approve").hasAuthority("SCOPE_finance:approve")
                .anyRequest().denyAll())
            .oauth2ResourceServer(r->r.jwt(j->{})).build();
    }
}
