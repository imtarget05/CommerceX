package demo.finance;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import java.io.InputStream;
import java.util.Properties;
import org.junit.jupiter.api.Test;

class FinanceRuntimeConfigurationTest {
    @Test
    void defaultRuntimeEnablesPrivateHttpApiOnDedicatedLoopbackPort() throws Exception {
        Properties properties = new Properties();
        try (InputStream input = getClass().getResourceAsStream("/application.properties")) {
            assertNotNull(input, "application.properties must be available on the runtime classpath");
            properties.load(input);
        }

        assertEquals("servlet", properties.getProperty("spring.main.web-application-type"));
        assertEquals("127.0.0.1", properties.getProperty("server.address"));
        assertEquals("8081", properties.getProperty("server.port"));
    }
}
